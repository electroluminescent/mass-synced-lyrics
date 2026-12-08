"""What the window can ask of the engine (RPC methods) and the events it gets back.

Methods (params → result):
  app.init                        → version, settings schema and values, sources, song list
  app.quit
  settings.set   {key, value}     → the value as stored               event settings {key: value}
  ingest         {paths, open, replace} → {job}                        events ingest, rows
                 (replace: a new list, as when music is opened on Find; else added to the list)
  ingest.stop
  library.rows                    → [row]
  library.remove {ids} / library.clear
  track.open     {id}             → {track, candidates, heard}         (lyrics read now, from the file and beside it)
  audio.copy     {id}             → path of the playback copy (later)  events audio {id, progress}
  edits.save     {id, choice, edits} → saved: your edits to a song, one list of operations per version
  heard.extract  {id, hint}       → words heard (later)               events heard {id, progress, text, add}
  heard.get      {id}             → the words heard, timed by the current Word timing setting
  heard.stop     (also stops vocals.make)
  vocals.make    {id}             → path of the separated vocals (later) events vocals {id, progress, text}

Events: log {lines}, ingest {state, found, read, added, first}, rows {add: [row]}, settings, audio.
"""
from __future__ import annotations

import json
import re
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from . import __version__, app_dir, decode, formats, heard, online, sources, vocals, wordsync, write
from .library import Library, walk
from .server import Deferred
from .settings import Store, schema_json


class Backend:
    def __init__(self, server, store: Store | None = None):
        self.server = server
        self.loop = server.loop
        self.store = store or Store()
        self.library = Library()
        self._ingest_cancel: threading.Event | None = None
        self._ingest_thread: threading.Thread | None = None
        self._job = 0
        self._pending_rows: list[dict] = []
        self._flush_timer = None
        self._copy_jobs: dict[str, Deferred] = {}
        self._pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="tags")
        self._decoder = ThreadPoolExecutor(max_workers=1, thread_name_prefix="decode")
        self._heard_cancel: threading.Event | None = None
        self._online_cancel: threading.Event | None = None
        self._heard_busy: str | None = None
        self.rpcs = {
            "app.init": self.app_init, "app.quit": self.app_quit, "app.busy": self.app_busy,
            "settings.set": self.settings_set,
            "ingest": self.ingest, "ingest.stop": self.ingest_stop,
            "library.rows": self.library.rows, "library.remove": self.library_remove,
            "library.clear": self.library_clear,
            "track.open": self.track_open, "audio.copy": self.audio_copy, "edits.save": self.edits_save,
            "heard.extract": self.heard_extract, "heard.align": self.heard_align,
            "online.find": self.online_find, "online.stop": self.online_stop, "online.wordsync": self.online_wordsync, "heard.stop": self.heard_stop, "heard.get": self.heard_get,
            "vocals.make": self.vocals_make, "lyrics.write": self.lyrics_write,
        }
        self._save_timer = None
        self.restored = 0
        if self.store.get("session_restore") != "fresh":
            self.restored = self.library.load(self.session_path())
        if self.store.migrated:
            self.loop.after(500, self.log, "Settings carried over from Mass Synced Lyrics 2.")

    def session_path(self) -> str:
        return os.path.join(app_dir(), "session.json")

    def save_session(self) -> None:
        """Soon: the song list, so the next start opens where you left off."""
        self.loop.cancel(self._save_timer)
        self._save_timer = self.loop.after(800, self._save_now)

    def _save_now(self) -> None:
        self._save_timer = None
        try:
            self.library.save(self.session_path())
        except OSError as e:
            self.log(f"Couldn't save the song list: {e}")

    def rpc(self, method: str):
        return self.rpcs.get(method)

    # ---------------------------------------------------------------- helpers
    def event(self, name: str, data=None) -> None:
        self.server.event(name, data)

    def log(self, *lines: str) -> None:
        self.event("log", {"lines": [time.strftime("%H:%M:%S  ") + ln for ln in lines]})

    def opts(self) -> dict:
        return dict(self.store.values)

    # ---------------------------------------------------------------- app
    def app_init(self) -> dict:
        return {"version": __version__, "schema": schema_json(), "settings": self.store.to_json(),
                "sources": [{"key": k, "label": lb, "status": st} for k, lb, st in sources.SOURCES],
                "formats": sorted(formats.EXT_FORMAT), "rows": self.library.rows(), "restored": self.restored,
                "cache_dir": decode.cache_dir(self.store.get("cache_dir")), "heard": dict(zip(("ok", "why"), heard.available()))}

    def app_busy(self) -> dict:
        return {"ingesting": bool(self._ingest_thread and self._ingest_thread.is_alive())}

    def app_quit(self) -> bool:
        self.loop.after(50, self.shutdown)
        return True

    def shutdown(self) -> None:
        if self._save_timer is not None:
            self._save_now()
        if self._ingest_cancel:
            self._ingest_cancel.set()
        self._pool.shutdown(wait=False, cancel_futures=True)
        self._decoder.shutdown(wait=False, cancel_futures=True)
        self.loop.stop()

    def settings_set(self, key: str, value):
        v = self.store.set(key, value)
        self.event("settings", {key: v})
        return v

    # ---------------------------------------------------------------- adding music
    def ingest(self, paths: list[str], open: bool = False, replace: bool = False) -> dict:  # noqa: A002
        paths = [p for p in (paths or []) if isinstance(p, str) and p]
        if not paths:
            return {"job": None}
        if self._ingest_thread and self._ingest_thread.is_alive():
            self._ingest_cancel.set()
            self._ingest_thread.join(timeout=2)
        if replace:
            self.library.clear()
            self._pending_rows = []
        self._job += 1
        job = self._job
        cancel = threading.Event()
        self._ingest_cancel = cancel
        opts = self.opts()
        self._ingest_thread = threading.Thread(target=self._ingest_worker, args=(job, paths, opts, cancel, open),
                                               daemon=True, name="ingest")
        self._ingest_thread.start()
        return {"job": job}

    def ingest_stop(self) -> bool:
        if self._ingest_cancel:
            self._ingest_cancel.set()
        return True

    def _ingest_worker(self, job: int, paths: list[str], opts: dict, cancel: threading.Event, open_: bool) -> None:
        post = self.loop.post
        found = read = added = 0
        first = None
        last_note = 0.0
        post(self.event, "ingest", {"job": job, "state": "running", "found": 0, "read": 0, "paths": paths})
        try:
            batch: list = []

            def drain(futs):
                nonlocal read, added, first
                for path, fut in futs:
                    try:
                        t = fut.result()
                    except Exception as e:      # one unreadable file doesn't stop the rest
                        post(self.log, f"Couldn't read {path}: {e}")
                        continue
                    read += 1
                    if self.library.add(t):
                        added += 1
                    if first is None:
                        first = t.id
                    post(self._queue_row, t.to_json())

            for path, listing in walk(paths, opts, cancel):
                found += 1
                batch.append((path, self._pool.submit(self.library.read_track, path, opts, listing)))
                if len(batch) >= 16:
                    drain(batch)
                    batch = []
                if time.monotonic() - last_note > 0.15:
                    last_note = time.monotonic()
                    post(self.event, "ingest", {"job": job, "state": "running", "found": found, "read": read,
                                                "current": path})
            drain(batch)
            state = "stopped" if cancel.is_set() else "done"
        except Exception as e:
            state = "error"
            post(self.log, f"Adding stopped: {type(e).__name__}: {e}")
        post(self._flush_rows)
        post(self.save_session)
        post(self.event, "ingest", {"job": job, "state": state, "found": found, "read": read, "added": added,
                                    "first": first, "open": open_})
        if state == "done":
            post(self.log, f"Added {added} song{'s' if added != 1 else ''}" +
                 (f" ({read - added} already in the list)" if read - added else "") +
                 (" from " + (paths[0] if len(paths) == 1 else f"{len(paths)} places") if paths else "") + ".")
            if found == 0:
                post(self.log, "No music found there (see Adding music ▸ Audio formats).")

    def _queue_row(self, row: dict) -> None:
        self._pending_rows.append(row)
        if self._flush_timer is None:
            self._flush_timer = self.loop.after(80, self._flush_rows)

    def _flush_rows(self) -> None:
        self.loop.cancel(self._flush_timer)
        self._flush_timer = None
        if self._pending_rows:
            rows, self._pending_rows = self._pending_rows, []
            self.event("rows", {"add": rows})

    def library_remove(self, ids: list[str]) -> bool:
        self.library.remove(ids or [])
        self.save_session()
        return True

    def library_clear(self) -> bool:
        self.library.clear()
        self.save_session()
        return True

    # ---------------------------------------------------------------- one song
    def track_open(self, id: str) -> dict:  # noqa: A002
        t = self.library.get(id)
        if t is None:
            raise KeyError("That song isn't in the list any more.")
        if not os.path.exists(t.path):
            raise FileNotFoundError(f"The file is gone: {t.path}")
        opts = self.opts()
        fresh = self.library.read_track(t.path, opts)       # the file may have changed since it was added
        self.library.add(fresh)
        self.save_session()
        cands = sources.local_candidates(fresh.path, fresh.info, opts)
        cands += online.cached(fresh.path, fresh.info.duration or None)     # found online before
        row = fresh.to_json()
        return {"track": row, "candidates": [c.to_json() for c in cands],
                "heard": self._heard_state(fresh.path), "edits": self._read_edits(fresh.id),
                "vocals": vocals.cached(fresh.path),
                "audio": {"native": row["native"], "path": fresh.path}}

    # ---------------------------------------------------------------- interpreting lyrics from audio (Interpreted)
    def _heard_state(self, path: str) -> dict:
        ok, why = heard.available()
        got = heard.cached(path, self.store.get("heard_model"), self.store.get("heard_source")) or heard.cached(path)
        if not got:
            return {"status": "none" if ok else "unavailable", "why": why, "words": []}
        gaps = bool(self.store.get("heard_gaps"))
        if gaps:
            got = heard.add_voiced(path, got)
        return {"status": "ready", "why": why, **heard.timed(got, self.store.get("heard_timing"), gaps)}

    def heard_get(self, id: str) -> dict:  # noqa: A002
        t = self.library.get(id)
        if t is None:
            raise KeyError("That song isn't in the list any more.")
        return self._heard_state(t.path)

    def _start_job(self, kind: str, id: str, run, on_done) -> Deferred:
        """One long job at a time (extracting lyrics, separating vocals), on its own thread."""
        d = Deferred()
        t = self.library.get(id)
        if t is None:
            d.reject("That song isn't in the list any more.")
            return d
        if self._heard_busy:
            d.reject("Busy with another song: stop that first.")
            return d
        cancel = threading.Event()
        self._heard_cancel, self._heard_busy = cancel, id
        post = self.loop.post

        def work():
            try:
                post(done, True, run(t, cancel))
            except decode.Cancelled:
                post(done, False, "Stopped.")
            except Exception as e:
                post(self.log, f"{kind} failed for {os.path.basename(t.path)}: {type(e).__name__}: {e}")
                post(done, False, f"{type(e).__name__}: {e}")

        def done(ok, value):
            self._heard_busy = None
            self._heard_cancel = None
            on_done(ok, value)
            (d.resolve if ok else d.reject)(value)

        threading.Thread(target=work, daemon=True, name=kind).start()
        return d

    def heard_extract(self, id: str, hint: str = "") -> Deferred:  # noqa: A002
        opts = self.opts()
        post = self.loop.post
        last = {"t": 0.0}

        def progress(f, text=None):
            now = time.monotonic()
            if now - last["t"] > 0.25 or f >= 1:
                last["t"] = now
                post(self.event, "heard", {"id": id, "progress": round(f, 3), "text": text})
                post(self.event, "activity", {"text": f"Interpreting lyrics: {text or ''}"})

        def run(t, cancel):
            name = os.path.basename(t.path)
            post(self.log, f"Interpreting lyrics from {name}: {opts['heard_model']} model, listening to "
                           f"{'the vocals' if opts['heard_source'] == 'vocals' else 'the whole mix'}.")
            res = heard.extract(t.path, model=opts["heard_model"], device=opts["heard_device"],
                                language=opts["heard_language"].strip(), hint=hint if opts["heard_hint"] else "",
                                source=opts["heard_source"], timing=opts["heard_timing"], gaps=bool(opts.get("heard_gaps", True)), cancel=cancel,
                                progress=progress, note=lambda n: post(self.event, "heard", {"id": id, "text": n}),
                                words_cb=lambda w: post(self.event, "heard", {"id": id, "add": w} if w is not None else {"id": id, "reset": True}),
                                log=lambda m: post(self.log, m))
            post(self.log, f"Interpreted {len(res['words'])} words from {name} ({res['model']}, "
                           f"{res['device'].upper()}, {res['seconds']} s).")
            return {"status": "ready", "why": "", **res, "vocals_path": vocals.cached(t.path)}

        def finished(ok, value):
            self.event("heard", {"id": id, "state": "done" if ok else "error"})
            self.event("activity", {"text": ""})

        return self._start_job("Interpreting lyrics", id, run, finished)

    # ---------------------------------------------------------------- synced lyrics online
    def online_find(self, id: str, limit: int | None = None) -> Deferred:  # noqa: A002
        """Search the services for synced lyrics of the song: the best `limit` (Versions per song) become versions.
        Runs beside interpreting (its own thread); one search at a time."""
        d = Deferred()
        t = self.library.get(id)
        if t is None:
            d.reject("That song isn't in the list any more.")
            return d
        if self._online_cancel is not None:
            d.reject("Already looking for synced lyrics.")
            return d
        opts = self.opts()
        limit = int(limit or opts.get("alt_lyrics") or 5)
        cancel = threading.Event()
        self._online_cancel = cancel
        post = self.loop.post
        last = {"t": 0.0}

        def progress(f, text=None):
            now = time.monotonic()
            if now - last["t"] > 0.2 or f >= 1:
                last["t"] = now
                post(self.event, "online", {"id": id, "progress": round(f, 3), "text": text})

        def work():
            try:
                info = t.info
                title = info.title or os.path.splitext(os.path.basename(t.path))[0]
                post(self.log, f"Looking for synced lyrics of {title}" + (f" by {info.artist}" if info.artist else "") + "…")
                cands = online.find(title, info.artist or info.albumartist, info.album, info.duration,
                                    services=opts.get("online_sources") or ["lrclib"], limit=limit,
                                    rpm=int(opts.get("requests_per_minute") or 80), cancel=cancel,
                                    progress=progress, log=lambda m: post(self.log, m))
                if opts.get("rank_by_heard", True):
                    hs = self._heard_state(t.path)
                    if hs.get("status") == "ready":
                        cands = online.rank_by_heard(cands, [w for w in hs["words"] if (w[3] if len(w) > 3 else 1) > 0])
                online.save(t.path, online.keep_word_synced(t.path, cands))
                post(self.log, f"Found {len(cands)} synced version{'s' if len(cands) != 1 else ''} of {title}.")
                post(d.resolve, {"candidates": [c.to_json() for c in cands]})
            except online.Cancelled:
                post(d.reject, "Stopped.")
            except Exception as e:  # noqa: BLE001
                post(self.log, f"Looking for synced lyrics failed: {type(e).__name__}: {e}")
                post(d.reject, f"{type(e).__name__}: {e}")
            finally:
                self._online_cancel = None
                post(self.event, "online", {"id": id, "state": "done"})

        threading.Thread(target=work, daemon=True).start()
        return d

    def online_wordsync(self, id: str, key: str) -> Deferred:  # noqa: A002
        """A found version's words and lines, timed word by word from the song (what was heard and its letters)."""
        d = Deferred()
        t = self.library.get(id)
        if t is None:
            d.reject("That song isn't in the list any more.")
            return d
        if self._online_cancel is not None:
            d.reject("Busy with synced lyrics already.")
            return d
        cancel = threading.Event()
        self._online_cancel = cancel
        post = self.loop.post
        last = {"t": 0.0}

        def progress(f, text=None):
            now = time.monotonic()
            if now - last["t"] > 0.2 or f >= 1:
                last["t"] = now
                post(self.event, "online", {"id": id, "progress": round(f, 3), "text": text})

        def work():
            try:
                src = next((c for c in online.cached(t.path, t.info.duration or None) if c.key == key), None)
                if src is None or not src.lyrics.synced:
                    raise RuntimeError("That version isn't there any more: look for synced lyrics again.")
                got = heard.cached(t.path, self.store.get("heard_model"), self.store.get("heard_source")) or heard.cached(t.path)
                if not got:
                    raise RuntimeError("Interpret the lyrics from the audio first.")
                if heard.can_align(got) and got.get("aligned_v") != heard.ALIGNED_VERSION:
                    got = heard.align_result(t.path, got, cancel=cancel, progress=lambda f, x=None: progress(0.5 * f, x))
                lp, vocab = heard.letter_probs(t.path, got, cancel=cancel,
                                               progress=lambda f, x=None: progress(0.5 + 0.4 * f, x))
                words = heard.timed(got, "align", True)["words"]
                progress(0.92, "Placing words")
                ly, st = wordsync.word_sync(src.lyrics, words, lp, vocab, got.get("voiced"), t.info.duration or None)
                pct = f" {round(src.fit * 100)}%" if src.fit is not None else ""
                base_name = re.sub(r"\s+\d+%$", "", src.label)
                cand = sources.Candidate(
                    "wordsync:" + src.key, "wordsync", "Word-synced", ly, base=src.key, fit=src.fit,
                    detail=f"{base_name}{pct}'s words and lines, timed word by word from the song: "
                           f"{st['twins']} of {st['words']} words matched to words heard, {st['letters']} placed by "
                           f"their sung letters")
                online.put_word_synced(t.path, cand)
                post(self.log, f"Word-synced {base_name}{pct}: {st['words']} words ({st['twins']} matched to words "
                               f"heard, {st['letters']} placed by their sung letters).")
                progress(1.0, "Word-synced")
                post(d.resolve, {"candidate": cand.to_json()})
            except (online.Cancelled, heard.Cancelled):
                post(d.reject, "Stopped.")
            except Exception as e:  # noqa: BLE001
                post(self.log, f"Word-syncing failed: {type(e).__name__}: {e}")
                post(d.reject, f"{e}")
            finally:
                self._online_cancel = None
                post(self.event, "online", {"id": id, "state": "done"})

        threading.Thread(target=work, daemon=True).start()
        return d

    def online_stop(self) -> bool:
        if self._online_cancel is not None:
            self._online_cancel.set()
        return True

    def heard_align(self, id: str) -> Deferred:  # noqa: A002
        """Align the words already heard to the sung letters (no listening again)."""
        post = self.loop.post
        last = {"t": 0.0}

        def progress(f, text=None):
            now = time.monotonic()
            if now - last["t"] > 0.25 or f >= 1:
                last["t"] = now
                post(self.event, "heard", {"id": id, "progress": round(f, 3), "text": text})
                post(self.event, "activity", {"text": f"Aligning lyrics: {text or ''}"})

        def run(t, cancel):
            got = heard.cached(t.path, self.store.get("heard_model"), self.store.get("heard_source")) or heard.cached(t.path)
            if not got:
                raise RuntimeError("Nothing interpreted for this song yet.")
            post(self.log, f"Aligning the interpreted words of {os.path.basename(t.path)} to the sung letters.")
            heard.align_result(t.path, got, cancel=cancel, progress=progress, log=lambda m: post(self.log, m),
                               note=lambda n: post(self.event, "heard", {"id": id, "text": n}))
            return {**self._heard_state(t.path), "vocals_path": vocals.cached(t.path)}

        def finished(ok, value):
            self.event("heard", {"id": id, "state": "done" if ok else "error"})
            self.event("activity", {"text": ""})

        return self._start_job("Aligning lyrics", id, run, finished)

    def vocals_make(self, id: str) -> Deferred:  # noqa: A002
        post = self.loop.post
        last = {"t": 0.0}

        def progress(f):
            now = time.monotonic()
            if now - last["t"] > 0.25 or f >= 1:
                last["t"] = now
                post(self.event, "vocals", {"id": id, "progress": round(f, 3), "text": f"Vocals {f * 100:.0f}%"})
                post(self.event, "activity", {"text": f"Separating vocals: {f * 100:.0f}%"})

        def run(t, cancel):
            t0 = time.monotonic()
            p = vocals.separate(t.path, progress=progress, cancel=cancel,
                                note=lambda n: post(self.event, "vocals", {"id": id, "text": n}))
            post(self.log, f"Separated the vocals of {os.path.basename(t.path)} in {time.monotonic() - t0:.0f} s.")
            return p

        def finished(ok, value):
            self.event("vocals", {"id": id, "state": "done" if ok else "error"})
            self.event("activity", {"text": ""})

        return self._start_job("Separating vocals", id, run, finished)

    def heard_stop(self) -> bool:
        if self._heard_cancel:
            self._heard_cancel.set()
        return True

    # ---------------------------------------------------------------- saving (Write lyrics)
    def lyrics_write(self, id: str, text: str) -> Deferred:  # noqa: A002
        """Save lyrics (the window's Edited, as LRC) into the song's file or beside it; then the song as it is now."""
        d = Deferred()
        t = self.library.get(id)
        if t is None:
            d.reject("That song isn't in the list any more.")
            return d
        opts = self.opts()
        post = self.loop.post

        def work():
            try:
                res = write.save(t.path, text, opts)
                fresh = self.library.read_track(t.path, opts)
                cands = sources.local_candidates(fresh.path, fresh.info, opts)
                cands += online.cached(fresh.path, fresh.info.duration or None)
                lines = sum(1 for ln in text.splitlines() if ln.strip())
                post(self.log, f"Saved {lines} lines of lyrics to {res['where']}: {os.path.basename(t.path)}"
                               + (f" ({res['note']})" if res["note"] else ""))

                def done():
                    self.library.add(fresh)
                    self.save_session()
                    d.resolve({"track": fresh.to_json(), "candidates": [c.to_json() for c in cands], **res})
                post(done)
            except Exception as e:  # noqa: BLE001
                post(self.log, f"Saving the lyrics failed: {type(e).__name__}: {e}")
                post(d.reject, f"{e}")

        threading.Thread(target=work, daemon=True).start()
        return d

    # ---------------------------------------------------------------- edits
    # Kept per song as operations on a version (see the window's edits.js), not as changed text: the same
    # list can be undone, redone, and later applied again when the version is updated.
    def _edits_path(self, tid: str) -> str:
        return os.path.join(app_dir(), "edits", tid + ".json")

    def _read_edits(self, tid: str) -> dict:
        try:
            with open(self._edits_path(tid), encoding="utf-8") as fh:
                d = json.load(fh)
            return d if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def edits_save(self, id: str, choice: str | None, edits: dict) -> bool:  # noqa: A002
        t = self.library.get(id)
        p = self._edits_path(id)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        data = {"path": t.path if t else "", "choice": choice,
                "edits": {k: v for k, v in (edits or {}).items() if v}, "saved": time.time()}
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False)
        os.replace(tmp, p)
        return True

    def audio_copy(self, id: str) -> Deferred:  # noqa: A002
        """The playback copy (decoded once, kept in the cache): for DSD and formats the window can't play."""
        t = self.library.get(id)
        d = Deferred()
        if t is None:
            d.reject("That song isn't in the list any more.")
            return d
        rate, bits = int(self.store.get("decode_rate")), int(self.store.get("decode_bits"))
        custom, max_mb = self.store.get("cache_dir"), int(self.store.get("cache_max_mb"))
        key = f"{id}:{rate}:{bits}"
        if key in self._copy_jobs:                            # already being made: answer both
            prev = self._copy_jobs[key]
            prev._bind_extra = getattr(prev, "_bind_extra", []) + [d]
            return d

        post = self.loop.post

        def progress(f: float) -> None:
            post(self.event, "audio", {"id": id, "progress": round(f, 3)})

        def work():
            try:
                post(self.event, "audio", {"id": id, "progress": 0.0, "state": "decoding"})
                t0 = time.monotonic()
                path = decode.playback_copy(t.path, rate, bits, custom, progress, max_mb=max_mb)
                secs = time.monotonic() - t0
                if secs > 1:
                    post(self.log, f"Playback copy of {os.path.basename(t.path)} made in {secs:.1f} s.")
                result = (True, path)
            except Exception as e:
                result = (False, f"Couldn't decode {os.path.basename(t.path)}: {type(e).__name__}: {e}")
            post(finish, result)

        def finish(result):
            job = self._copy_jobs.pop(key, d)
            for x in [job] + getattr(job, "_bind_extra", []):
                (x.resolve if result[0] else x.reject)(result[1])
            post(self.event, "audio", {"id": id, "progress": 1.0, "state": "ready" if result[0] else "error"})

        self._copy_jobs[key] = d
        self._decoder.submit(work)
        return d
