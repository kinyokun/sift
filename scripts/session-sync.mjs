// Run with Node 22.15+ and TypeScript stripping enabled. The real store runs
// with deterministic timers and an in-memory stand-in for Tauri commands.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const lib = new URL("../src/lib/", import.meta.url).href;
registerHooks({
  resolve(name, context, next) {
    return next(context.parentURL?.startsWith(lib) && name.startsWith("./") ? name + ".ts" : name, context);
  },
});
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { api } = await import("../src/lib/api.ts");
const { useStore } = await import("../src/lib/store.ts");
const state = useStore.getState;
const folder = "/test";
const photo = (i) => {
  const name = i + ".jpg", id = folder + "/" + name;
  return { name, id, paths: [id], size: 100, raw: false, dir: "", mtime: 0 };
};
function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useStore.setState({ folder: null, settings: { ...state().settings, localOnly: false, folderResults: true, xmpSync: false } });
  const saves = [];
  Object.assign(api, {
    scanFolder: async () => [photo(0), photo(1)],
    loadSession: async () => null,
    setLastSession: async () => {},
    clearLastSession: async () => {},
    folderChanges: async () => ({ stamp: "a", results: false }),
    groupShots: async () => [],
    keptBriefs: async () => [],
    readBriefs: async (paths) => paths.map(() => ({ rating: 0 })),
    saveSession: async (path, session, dirs) => {
      saves.push({ session, dirs });
      return null;
    },
  });
  return {
    saves,
    advance: async (ms) => {
      await setImmediate();
      t.mock.timers.tick(ms);
      await setImmediate();
    },
  };
}

test("remote results arriving during layout seed the first grid and autosave", async (t) => {
  const { advance, saves } = setup(t);
  const response = Promise.withResolvers(), layout = Promise.withResolvers();
  const save = api.saveSession;
  api.saveSession = async (...args) => {
    await save(...args);
    return saves.length === 1 ? response.promise : null;
  };
  api.keptBriefs = () => layout.promise;
  const opening = state().openFolder(folder);
  await advance(450);
  assert.equal(state().loading, true);
  const remote = { flags: { "0.jpg": 1 }, tags: [{ id: "t1", name: "A", color: 1 }], tagged: { "0.jpg": ["t1"] } };
  response.resolve(remote);
  await advance(150);
  layout.resolve([]);
  await opening;
  assert.deepEqual(state().flags, remote.flags);
  assert.deepEqual(state().tags, remote.tags);
  await advance(250);
  assert.deepEqual(saves[1].session.flags, remote.flags);
  assert.deepEqual(saves[1].session.tagged, remote.tagged);
});

test("a slow share cannot be overwritten by a queued stale autosave and newer edits win", async (t) => {
  const { advance, saves } = setup(t);
  const response = Promise.withResolvers();
  const save = api.saveSession;
  api.saveSession = async (...args) => {
    await save(...args);
    return saves.length === 1 ? response.promise : null;
  };
  const opening = state().openFolder(folder);
  await advance(350);
  await opening;
  await advance(300);
  state().flag([photo(1).id], -1);
  await advance(300);
  assert.equal(saves.length, 1);
  response.resolve({ flags: { "0.jpg": 1, "1.jpg": 1 } });
  await advance(0);
  const expected = { "0.jpg": 1, "1.jpg": -1 };
  assert.deepEqual(state().flags, expected);
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[1].session.flags, expected);
});

test("failed shared writes get another attempt without editing", async (t) => {
  const { advance, saves } = setup(t);
  const save = api.saveSession;
  api.saveSession = async (...args) => {
    await save(...args);
    return saves.length <= 2 ? { resultsPending: true } : null;
  };
  await state().openFolder(folder);
  assert.equal(state().toast.text, "resultsPending");
  await advance(250);
  await advance(10000);
  assert.equal(saves.length, 3);
  await advance(10000);
  assert.equal(saves.length, 3);
});

test("navigation and close are ordered even while an old save is still in progress", async (t) => {
  const { advance } = setup(t);
  const delayedWrite = Promise.withResolvers(), delayedOpen = Promise.withResolvers();
  const nav = [];
  api.setLastSession = async (path) => {
    if (path === folder) await delayedOpen.promise;
    nav.push(path);
  };
  api.clearLastSession = async () => { nav.push(null); };
  await state().openFolder(folder);
  api.saveSession = async (path) => path === folder ? delayedWrite.promise : null;
  await state().openFolder("/other");
  state().closeFolder();
  const flush = state().flushEdits();
  let done = false;
  void flush.then(() => { done = true; });
  await advance(0);
  assert.deepEqual(nav, []);
  delayedOpen.resolve();
  await advance(0);
  assert.deepEqual(nav, [folder, "/other", null]);
  assert.equal(done, false);
  delayedWrite.resolve(null);
  await flush;
  assert.equal(done, true);
  assert.deepEqual(nav, [folder, "/other", null]);
});

test("installing an update waits for both metadata and the resulting save", async (t) => {
  const { advance } = setup(t);
  await state().openFolder(folder);
  const rating = Promise.withResolvers(), saved = Promise.withResolvers();
  const events = [];
  api.setRating = async () => { events.push("rating"); return rating.promise; };
  api.saveSession = async () => { events.push("save"); return saved.promise; };
  api.updateInstall = async () => { events.push("install"); };
  const edit = state().rate([photo(0).id], 5);
  useStore.setState({ update: { phase: "ready", offer: { version: "1.2.3", ready: true } } });
  const install = state().installUpdate();
  await advance(0);
  assert.deepEqual(events, ["rating"]);
  rating.resolve("embedded");
  await edit;
  await advance(0);
  assert.deepEqual(events, ["rating", "save"]);
  saved.resolve(null);
  await install;
  assert.deepEqual(events, ["rating", "save", "install"]);
});

test("a failed local save retains incoming changes for its retry", async (t) => {
  const { advance, saves } = setup(t);
  const save = api.saveSession;
  api.saveSession = async (...args) => {
    await save(...args);
    return saves.length === 1 ? { sessionFailed: true, flags: { "0.jpg": 1 } } : null;
  };
  await state().openFolder(folder);
  assert.equal(state().toast.text, "sessionFailed");
  await advance(250);
  assert.deepEqual(saves[1].session.flags, { "0.jpg": 1 });
});

test("local-only sessions neither request nor save shared results, even during background reads", async (t) => {
  const { advance, saves } = setup(t);
  state().setSettings({ localOnly: true, xmpSync: true });
  const reads = [];
  api.folderChanges = async (path, deep, shared) => {
    reads.push(shared);
    return { stamp: "a", results: false };
  };
  api.loadSession = async () => ({ localRatings: { "0.jpg": 2 } });
  api.keptBriefs = async () => [{ rating: 5 }, { rating: 4 }];
  api.readBriefs = async () => [{ rating: 1, flag: 1, subjects: ["tag"] }, { rating: 0 }];
  await state().openFolder(folder);
  await advance(250);
  await advance(2500);
  assert.deepEqual(reads, [false]);
  assert.deepEqual(saves.map((x) => x.dirs), [null]);
  assert.deepEqual(saves[0].session.localRatings, { "0.jpg": 2 });
  assert.deepEqual(state().ratings, { [photo(0).id]: 2 });
  assert.deepEqual(state().flags, {});
  assert.deepEqual(state().tags, []);
});

test("zero from a sidecar refresh clears cached stars, an unreadable file keeps them", async (t) => {
  const { advance } = setup(t);
  api.keptBriefs = async () => [{ rating: 5 }, { rating: 4 }];
  api.readBriefs = async () => [{ rating: 0 }, null];
  await state().openFolder(folder);
  await advance(2500);
  assert.deepEqual(state().ratings, { [photo(1).id]: 4 });
});

test("10,000 shots share one batch ID, and a new scan uses a new one", async (t) => {
  setup(t);
  const calls = [];
  api.scanFolder = async () => Array.from({ length: 10000 }, (_, i) => photo(i));
  api.readBriefs = async (paths, fresh, background, batch) => {
    calls.push(batch);
    return paths.map(() => ({ rating: 0 }));
  };
  await state().openFolder(folder);
  assert.equal(calls.length, 84);
  assert.ok(calls.every(({ pass, last }, i) => pass === calls[0].pass && last === (i === 83)));
  await state().openFolder(folder);
  assert.notEqual(calls[84].pass, calls[0].pass);
});

test("a queued XMP job cannot publish tags entered after switching to local mode", async (t) => {
  setup(t);
  await state().openFolder(folder);
  const gate = Promise.withResolvers();
  const writes = [];
  api.syncXmpFlag = async (paths) => { writes.push(paths); await gate.promise; };
  api.syncXmpTags = async (_, tags) => { writes.push(tags); };
  state().setSettings({ xmpSync: true });
  state().flag([photo(0).id, photo(1).id], 1);
  await setImmediate();
  state().tag([photo(0).id], state().addTag("Public"));
  state().setSettings({ localOnly: true });
  state().tag([photo(0).id], state().addTag("Private"));
  gate.resolve();
  await state().flushEdits();
  assert.deepEqual(writes, [[photo(0).id]]);
});

test("local grades undo to no override and paired files keep distinct write-back values", async (t) => {
  setup(t);
  const a = photo(0);
  const raw = "/test/0.NEF";
  const calls = [];
  api.setRating = async (paths, stars) => { calls.push([paths, stars]); return "embedded"; };
  api.scanFolder = async () => [a, { ...photo(1), id: raw, name: "0.NEF", paths: [raw] }];
  state().setSettings({ localOnly: true });
  await state().openFolder(folder);
  await state().rate([a.id], 2);
  state().undoEdit();
  assert.deepEqual(state().localRatings, {});
  state().redoEdit();
  await state().rate([raw], 5);
  api.scanFolder = async () => [{ ...a, paths: [a.id, raw], paired: true }];
  await state().reload();
  state().setSettings({ localOnly: false });
  await state().rate([a.id], 1);
  assert.deepEqual(calls, []);
  await state().publishRatings();
  assert.deepEqual(calls, [[[a.id], 2], [[raw], 5]]);
  assert.deepEqual(state().localRatings, {});
});

test("rapid ratings use the last committed value for undo, and a failed undo is retryable", async (t) => {
  setup(t);
  const id = photo(0).id;
  let disk = 1;
  let refused = true;
  api.readBriefs = async () => [{ rating: disk }];
  api.setRating = async (_, value) => {
    if (value === 4 || (refused && value === 1)) throw Error("offline");
    disk = value;
    return "embedded";
  };
  await state().openFolder(folder);
  await Promise.all([state().rate([id], 4), state().rate([id], 5)]);
  state().undoEdit();
  await state().flushEdits();
  assert.equal(disk, 5);
  assert.equal(state().failedRatings[id], 1);
  refused = false;
  state().undoEdit();
  await state().flushEdits();
  assert.equal(disk, 1);
  assert.deepEqual(state().failedRatings, {});
});
