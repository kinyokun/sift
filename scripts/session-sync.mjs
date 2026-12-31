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
const { useStore, visibleItems } = await import("../src/lib/store.ts");
const state = useStore.getState;
const folder = "/test";
const photo = (i) => {
  const name = i + ".jpg", id = folder + "/" + name;
  return { name, id, paths: [id], size: 100, raw: false, dir: "", mtime: 0 };
};
function setup(t) {
  // Its timer belongs to the clock of the test before, which this one must not touch.
  state().dismissAlert();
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
    saveSession: async (path, session, dirs, settle) => {
      saves.push({ session, dirs, settle });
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

test("photos looked at and set aside elsewhere come in without undoing what happened here meanwhile", async (t) => {
  const { advance, saves } = setup(t);
  api.scanFolder = async () => [0, 1, 2, 3].map(photo);
  const save = api.saveSession;
  // Another computer looked at 0 and 1 and set 1 aside.
  api.saveSession = async (...args) => (await save(...args), saves.length === 1 ? { viewed: { "0.jpg": 1, "1.jpg": 1 }, later: { "1.jpg": 1 } } : null);
  await state().openFolder(folder);
  assert.deepEqual([[...state().viewed], Object.keys(state().later)], [["0.jpg", "1.jpg"], ["1.jpg"]]);

  await advance(300);
  assert.deepEqual(saves.at(-1).session.workspace.viewed, ["0.jpg", "1.jpg"]);

  // A slow answer about 1 and 3, while 1 is decided and 2 is set aside here.
  const answer = Promise.withResolvers();
  api.saveSession = async (...args) => (await save(...args), saves.at(-1).slow = true, saves.filter((s) => s.slow).length === 1 ? answer.promise : null);
  state().openViewer(folder + "/2.jpg");
  await advance(300);
  state().defer([folder + "/2.jpg"]);
  state().flag([folder + "/1.jpg"], 1);
  answer.resolve({ viewed: { "3.jpg": 1 }, later: { "3.jpg": 1 } });
  await advance(300);
  assert.deepEqual(Object.keys(state().later).sort(), ["2.jpg", "3.jpg"]);
  assert.deepEqual([...state().viewed].sort(), ["0.jpg", "1.jpg", "2.jpg", "3.jpg"]);
  await advance(300);
  assert.deepEqual(saves.at(-1).session.workspace.later.sort(), ["2.jpg", "3.jpg"]);
  assert.equal(saves.at(-1).settle, false);
  state().closeFolder();
  await advance(0);
  assert.equal(saves.at(-1).settle, true, "leaving the folder writes what waited");
});

test("two cameras' clocks are aligned by a pair of photos, for sorting only, and stay so after a reload", async (t) => {
  const { advance, saves } = setup(t);
  // Camera B runs 2 minutes ahead: its photo 1 was taken with 0, its photo 3 before 2.
  const taken = { 0: ["A", "2026-05-01 23:59:00"], 1: ["B", "2026-05-02 00:01:00"], 2: ["A", "2026-05-02 00:00:30"], 3: ["B", "2026-05-02 00:02:10"] };
  api.scanFolder = async () => [0, 1, 2, 3].map(photo);
  api.readBriefs = async (paths) => paths.map((p) => ({ rating: 0, camera: taken[p.at(-5)][0], date: taken[p.at(-5)][1] }));
  await state().openFolder(folder);
  await advance(300);
  const id = (i) => folder + `/${i}.jpg`;
  state().setSort("time");
  const order = () => visibleItems(state()).map((it) => it.name[0]).join("");
  assert.equal(order(), "0213");
  state().alignClocks([id(0), id(2)]);
  assert.equal(state().toast.text, "clocksPick", "one camera");
  state().alignClocks([id(0), id(1)]);
  assert.deepEqual(state().clocks, { B: -120 });
  assert.equal(state().toast.text, "clocksAligned:−2:00,B");
  assert.equal(order(), "0132");
  assert.equal(state().dates[id(1)], taken[1][1], "the time shown stays the recorded one");
  // Aligned again by another pair, the same camera is corrected anew.
  state().alignClocks([id(3), id(2)]);
  assert.deepEqual(state().clocks, { B: -100 });
  await advance(300);
  const session = structuredClone(saves.at(-1).session);
  assert.deepEqual(session.clocks, { B: -100 });
  state().closeFolder();
  api.loadSession = async () => session;
  await state().openFolder(folder);
  await advance(300);
  assert.equal(order(), "0123", "3 and 2 are the same moment: by name");
  state().clearClocks();
  assert.equal(order(), "0213");
  state().setSort("name");
});

test("failed shared writes get another attempt without editing", async (t) => {
  const { advance, saves } = setup(t);
  const save = api.saveSession;
  api.saveSession = async (...args) => {
    await save(...args);
    return saves.length <= 2 ? { resultsPending: true } : null;
  };
  await state().openFolder(folder);
  assert.equal(state().alert.text, "resultsPending");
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
  api.setRatings = async () => { events.push("rating"); return rating.promise; };
  api.saveSession = async () => { events.push("save"); return saved.promise; };
  api.updateInstall = async () => { events.push("install"); };
  const edit = state().rate([photo(0).id], 5);
  useStore.setState({ update: { phase: "ready", offer: { version: "1.2.3", ready: true } } });
  const install = state().installUpdate();
  await advance(0);
  assert.deepEqual(events, ["rating"]);
  rating.resolve(["embedded"]);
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
  assert.equal(state().alert.text, "sessionFailed");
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
  api.syncXmp = async (edits) => { writes.push(edits); await gate.promise; return 0; };
  state().setSettings({ xmpSync: true });
  state().flag([photo(0).id, photo(1).id], 1);
  await setImmediate();
  state().tag([photo(0).id], state().addTag("Public"));
  state().setSettings({ localOnly: true });
  state().tag([photo(0).id], state().addTag("Private"));
  gate.resolve();
  await state().flushEdits();
  assert.deepEqual(writes, [[0, 1].map((i) => ({ paths: [photo(i).id], flag: 1 }))]);
});

test("local grades undo to no override and paired files keep distinct write-back values", async (t) => {
  setup(t);
  const a = photo(0);
  const raw = "/test/0.NEF";
  const calls = [];
  api.setRatings = async (shots) => shots.map(({ paths, rating }) => { calls.push([paths, rating]); return "embedded"; });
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

test("RAW stars go beside the RAW when chosen, as chosen when they were given", async (t) => {
  setup(t);
  const raw = "/test/0.NEF";
  const calls = [];
  const gate = Promise.withResolvers();
  api.scanFolder = async () => [{ ...photo(0), id: raw, name: "0.NEF", paths: [raw], raw: true }, photo(1)];
  api.setRatings = async (shots, rawSidecar) => {
    calls.push([shots[0].rating, rawSidecar]);
    await gate.promise;
    return shots.map(() => "sidecar");
  };
  assert.equal(state().settings.rawSidecar, false);
  await state().openFolder(folder);
  state().setSettings({ rawSidecar: true });
  const first = state().rate([raw], 4);
  const second = state().rate([raw], 0);
  state().setSettings({ rawSidecar: false });
  const third = state().rate([raw], 2);
  gate.resolve();
  await Promise.all([first, second]);
  await third;
  assert.deepEqual(calls, [[4, true], [0, true], [2, false]]);
  assert.equal(state().toast?.text, "sidecar");
  // What was chosen is not announced each time; what was not still is.
  state().setSettings({ rawSidecar: true });
  useStore.setState({ toast: null });
  await state().rate([raw], 5);
  assert.equal(state().toast, null);
  await state().rate([photo(1).id], 5);
  assert.equal(state().toast?.text, "sidecar");
  state().undoEdit();
  await state().flushEdits();
  assert.deepEqual(calls.at(-1), [0, true]);
  // Local-only culling writes nothing either way, until it is asked to.
  calls.length = 0;
  state().setSettings({ localOnly: true });
  await state().rate([raw], 3);
  assert.deepEqual(calls, []);
  state().setSettings({ localOnly: false });
  await state().publishRatings();
  assert.deepEqual(calls, [[3, true]]);
  state().setSettings({ rawSidecar: false });
});

test("rapid ratings use the last committed value for undo, and a failed undo is retryable", async (t) => {
  setup(t);
  const id = photo(0).id;
  let disk = 1;
  let refused = true;
  api.readBriefs = async () => [{ rating: disk }];
  api.setRatings = async ([{ rating }]) => {
    if (rating === 4 || (refused && rating === 1)) return [null];
    disk = rating;
    return ["embedded"];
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

test("a failed batch keeps undo only for the primary rating confirmed changed on disk", async (t) => {
  setup(t);
  const [a, b, c] = [0, 1, 2].map(photo);
  const disk = { [a.id]: 4, [b.id]: 2, [c.id]: 1 };
  api.scanFolder = async () => [{ ...a, paths: [a.id, "/test/0.NEF"], paired: true }, b, c];
  api.readBriefs = async (paths) => paths.map((path) => ({ rating: disk[path] }));
  const calls = [];
  api.setRatings = async (shots) => shots.map(({ paths: [id], rating }) => {
    calls.push([id, rating]);
    if (shots.length === 2) {
      // The first JPEG changed before a companion failed. The second was never touched.
      if (id === a.id) disk[id] = rating;
      return null;
    }
    disk[id] = rating;
    return "embedded";
  });
  await state().openFolder(folder);
  await state().rate([c.id], 3);
  await state().rate([a.id, b.id], 0);
  assert.deepEqual(state().failedRatings, { [a.id]: 0, [b.id]: 0 });
  assert.equal(state().alert.text, "ratingPartial:0,2");
  assert.equal(state().ratings[a.id], 0);
  state().undoEdit();
  await state().flushEdits();
  assert.deepEqual(disk, { [a.id]: 4, [b.id]: 2, [c.id]: 3 });
  assert.deepEqual(state().failedRatings, { [b.id]: 0 });
  state().redoEdit();
  await state().flushEdits();
  await state().retryRatings();
  assert.deepEqual(calls.slice(3), [[a.id, 4], [a.id, 0], [b.id, 0]]);
  assert.deepEqual(state().failedRatings, {});
});

test("retrying a partial write preserves its original undo value", async (t) => {
  setup(t);
  const id = photo(0).id;
  let disk = 2;
  let attempts = 0;
  api.readBriefs = async () => [{ rating: disk }];
  api.setRatings = async ([{ rating }]) => {
    disk = rating;
    return [++attempts === 1 ? null : "embedded"];
  };
  await state().openFolder(folder);
  await state().rate([id], 5);
  assert.equal(state().failedRatings[id], 5);
  await state().retryRatings();
  assert.deepEqual(state().failedRatings, {});
  state().undoEdit();
  await state().flushEdits();
  assert.equal(disk, 2);
});

test("local write-back keeps an equally rated pair together on failure and retry", async (t) => {
  setup(t);
  const raw = "/test/0.NEF", jpg = photo(0), other = photo(1);
  const pair = { ...jpg, id: raw, name: "0.NEF", paths: [raw, jpg.id], paired: true, locked: true };
  api.scanFolder = async () => [pair, other];
  await state().openFolder(folder);
  state().setSettings({ localOnly: true, rawSidecar: true });
  await state().rate([raw], 0);
  await state().rate([other.id], 4);
  state().setSettings({ localOnly: false });
  const calls = [];
  api.setRatings = async (shots, rawSidecar) => {
    calls.push({ shots, rawSidecar, pending: state().pendingRatings });
    return calls.length === 1 ? [null, "embedded"] : ["sidecar"];
  };
  await state().publishRatings();
  const clear = { paths: [raw, jpg.id], rating: 0 };
  assert.deepEqual(calls[0], { shots: [clear, { paths: [other.id], rating: 4 }], rawSidecar: true, pending: 3 });
  assert.deepEqual(state().localRatings, { "0.NEF": 0, "0.jpg": 0 });
  assert.equal(state().alert.text, "publishPartial:1,2");
  await state().publishRatings();
  assert.deepEqual(calls[1], { shots: [clear], rawSidecar: true, pending: 2 });
  assert.deepEqual(state().localRatings, {});
  state().setSettings({ rawSidecar: false });
});

test("local write-back retains only a failed file of a pair for the next attempt", async (t) => {
  setup(t);
  const jpg = photo(0), raw = "/test/0.NEF";
  api.scanFolder = async () => [{ ...jpg, id: raw, name: "0.NEF", paths: [raw, jpg.id], paired: true }];
  await state().openFolder(folder);
  useStore.setState({ localRatings: { "0.NEF": 5, "0.jpg": 2 } });
  const calls = [];
  api.setRatings = async (shots) => {
    calls.push(shots);
    return calls.length === 1 ? [null, "embedded"] : ["sidecar"];
  };
  await state().publishRatings();
  assert.deepEqual(state().localRatings, { "0.NEF": 5 });
  assert.equal(state().alert.text, "publishPartial:1,1");
  await state().publishRatings();
  assert.deepEqual(calls, [
    [{ paths: [raw], rating: 5 }, { paths: [jpg.id], rating: 2 }],
    [{ paths: [raw], rating: 5 }],
  ]);
  assert.deepEqual(state().localRatings, {});
});

test("restoring one selected frame never selects a newly visible sibling in its burst", async (t) => {
  setup(t);
  const { framesOf, visibleEntries } = await import("../src/lib/store.ts");
  state().setSettings({ stacks: true, keepSelectionOnFilter: true });
  api.loadSession = async () => ({ starFilter: [5], workspace: { selected: ["0.jpg"], expanded: [], hidden: [] } });
  api.readBriefs = async (paths) => paths.map(() => ({ rating: 5 }));
  api.groupShots = async (paths) => [{ kind: "burst", ids: paths }];
  await state().openFolder(folder);
  const cells = visibleEntries(state());
  assert.deepEqual(framesOf(cells, state().selection).map((it) => it.id), [photo(0).id]);
  assert.equal(cells.length, 2);
});

test("early layout on a slow disk preserves the selected frame and resumes its filtered viewer", async (t) => {
  const { saves, advance } = setup(t);
  const layout = Promise.withResolvers();
  api.keptBriefs = () => layout.promise;
  api.loadSession = async () => ({
    starFilter: [5], cursor: "0.jpg", viewer: true, workspace: { selected: ["0.jpg"], hidden: [], expanded: [] },
  });
  api.readBriefs = async (paths) => paths.map((path) => ({ rating: path === photo(0).id ? 5 : 0 }));
  const opening = state().openFolder(folder);
  await advance(950);
  await advance(550);
  // The first save timer has fired, but the EXIF needed to resolve the filter is still pending.
  for (const { session } of saves) {
    assert.deepEqual(session.workspace.selected, ["0.jpg"]);
    assert.equal(session.viewer, true);
  }
  layout.resolve([]);
  await opening;
  await advance(300);
  assert.deepEqual(state().selection, [photo(0).id]);
  assert.equal(state().viewer?.ids[state().viewer.index], photo(0).id);
  await state().flushEdits();
  assert.deepEqual(saves.at(-1).session.workspace.selected, ["0.jpg"]);
  assert.equal(saves.at(-1).session.viewer, true);
});

test("a rescan while photos arrive keeps the same pass, position and frozen queue", async (t) => {
  const { saves } = setup(t);
  await state().openFolder(folder);
  state().startPass("unseen");
  state().setViewerIndex(1);
  api.scanFolder = async () => [photo(0), photo(1), photo(2)];
  await state().refresh(true);
  const viewer = state().viewer;
  assert.equal(viewer?.pass, "unseen");
  assert.equal(viewer.index, 1);
  assert.deepEqual(viewer.ids, [photo(0).id, photo(1).id]);
  await state().flushEdits();
  assert.deepEqual(saves.at(-1).session.workspace.pass, { stage: "unseen", queue: ["0.jpg", "1.jpg"], current: "1.jpg" });
});

test("an unsuccessful file rating keeps a previously rated photo set aside", async (t) => {
  const { saves } = setup(t);
  const { passOf } = await import("../src/lib/store.ts");
  api.readBriefs = async (paths) => paths.map(() => ({ rating: 3 }));
  api.setRatings = async () => { throw Error("offline"); };
  await state().openFolder(folder);
  state().defer([photo(0).id]);
  await state().rate([photo(0).id], 4);
  assert.equal(state().ratings[photo(0).id], 3);
  assert.equal(state().failedRatings[photo(0).id], 4);
  assert.equal(passOf(state(), photo(0)), "later");
  await state().flushEdits();
  assert.deepEqual(saves.at(-1).session.workspace.later, ["0.jpg"]);
});

test("a batch that partly fails keeps the stars that were written and reports the rest", async (t) => {
  setup(t);
  const calls = [];
  api.scanFolder = async () => Array.from({ length: 500 }, (_, i) => photo(i));
  api.readBriefs = async (paths) => paths.map(() => ({ rating: 2 }));
  api.setRatings = async (shots) => { calls.push(shots.length); return shots.map((_, i) => (i % 100 ? "embedded" : null)); };
  await state().openFolder(folder);
  await state().rate(state().items.map((it) => it.id), 4);
  assert.deepEqual(calls, [500]);
  assert.equal(Object.values(state().ratings).filter((r) => r === 4).length, 495);
  assert.deepEqual(Object.keys(state().failedRatings), [0, 100, 200, 300, 400].map((i) => photo(i).id));
  assert.equal(state().ratings[photo(100).id], 2);
  assert.equal(state().alert.text, "ratingPartial:495,5");
  assert.equal(state().pendingRatings, 0);
});

test("a failure stays on screen while other notices come and go", async (t) => {
  setup(t);
  state().notify("error:Permission denied (os error 13)");
  state().notify("undone");
  t.mock.timers.tick(3000);
  assert.equal(state().toast, null);
  assert.ok(state().alert);
  state().holdAlert(true);
  t.mock.timers.tick(60000);
  assert.ok(state().alert);
  state().holdAlert(false);
  t.mock.timers.tick(12000);
  assert.equal(state().alert, null);
});

test("undo and redo of a committed rating also restore and clear the explicit second-pass mark", async (t) => {
  setup(t);
  const { passOf } = await import("../src/lib/store.ts");
  let disk = 3;
  api.readBriefs = async (paths) => paths.map(() => ({ rating: disk }));
  api.setRatings = async ([{ rating }]) => { disk = rating; return ["embedded"]; };
  await state().openFolder(folder);
  state().defer([photo(0).id]);
  await state().rate([photo(0).id], 4);
  assert.equal(passOf(state(), photo(0)), "decided");
  state().undoEdit();
  await state().flushEdits();
  assert.equal(disk, 3);
  assert.equal(passOf(state(), photo(0)), "later");
  state().redoEdit();
  await state().flushEdits();
  assert.equal(disk, 4);
  assert.equal(passOf(state(), photo(0)), "decided");
});

test("pasting an edit does not include a hidden photo or change the reference, and reverts as one edit", async (t) => {
  setup(t);
  const targets = [0,1,2,3].map(photo);
  api.scanFolder = async () => targets;
  await state().openFolder(folder);
  const ids = targets.map((it) => it.id);
  state().setExposure([ids[0]], 0.7);
  state().setCurve([ids[0]], "0,0,128,140,255,255");
  state().setCrop([ids[0]], [0.1,0.1,0.6,0.4]);
  state().turn([ids[0]], 1);
  state().copyEdits(ids[0]);
  state().pasteEdits(ids);
  state().setQuery("1.jpg");
  state().applyRecipe(["curves","exposures"]);
  assert.deepEqual(state().exposures,{"0.jpg":0.7});
  state().clearFilters();
  state().pasteEdits([ids[1],ids[2],ids[0]]);
  assert.deepEqual(state().recipeTargets,ids.slice(1,3));
  state().applyRecipe(["curves","exposures"]);
  assert.equal(Object.keys(state().curves).length,3);
  assert.deepEqual(state().exposures,{"0.jpg":0.7,"1.jpg":0.7,"2.jpg":0.7});
  assert.equal(state().turns["1.jpg"],undefined);
  assert.equal(state().crops["1.jpg"],undefined);
  state().undoEdit();
  assert.deepEqual(state().exposures,{"0.jpg":0.7});
  assert.deepEqual(Object.keys(state().curves),["0.jpg"]);
  state().redoEdit();
  assert.equal(Object.keys(state().curves).length,3);
  state().pasteEdits([ids[3]]);
  state().applyRecipe(["turns","crops"]);
  assert.deepEqual(state().crops["3.jpg"],state().crops["0.jpg"]);
  assert.equal(state().turns["3.jpg"],1);
  await state().flushEdits();
});

test("shortcut profiles have no collisions and localized action names", async () => {
  const {ACTIONS, KEY_STYLES, resolveKeys} = await import("../src/lib/shortcuts.ts");
  const {stringsFor} = await import("../src/lib/i18n.ts");
  for (const keys of Object.values(KEY_STYLES)) {
    const used = Object.values(keys).filter(Boolean);
    assert.equal(new Set(used).size, used.length);
    assert.deepEqual(resolveKeys(keys),keys);
  }
  for (const locale of ["zh","en"]) {
    const t = stringsFor(locale);
    for (const a of ACTIONS) assert.ok(t.actions[a],a);
    assert.equal(/[\u4e00-\u9fff]/.test(t.passSecond),locale==="zh");
    assert.equal(/[\u4e00-\u9fff]/.test(t.recipeSync),locale==="zh");
  }
});

test("long navigation sessions checkpoint even without a pause in navigation", async (t) => {
  const { advance, saves }=setup(t);
  await state().openFolder(folder);
  state().startPass("unseen");
  const start=saves.length;
  for(let i=0; i<30; i++){
    state().setViewerIndex(i%2);
    await advance(110);
  }
  assert.ok(saves.length>start);
  assert.equal(saves.at(-1).session.workspace.pass.stage,"unseen");
});

// Check the frames a batch action receives, not just the selected cell IDs.
async function stackGrid(t, folded = true, kinds = ["burst", "burst", "bracket", "pixelshift"]) {
  const previous = state(), originalApi = { ...api };
  t.after(() => {
    Object.assign(api, originalApi);
    useStore.setState(previous);
  });
  const { advance, saves } = setup(t);
  const { framesOf, visibleEntries } = await import("../src/lib/store.ts");
  const photos = [];
  const groups = kinds.map((kind) => {
    const frames = Array.from({ length: kind === "timelapse" ? 3 : 2 }, (_, i) => photo(photos.length + i));
    photos.push(...frames);
    return { kind, ids: frames.map((it) => it.id) };
  });
  const id = (i) => photos[i].id;
  api.scanFolder = async () => photos;
  api.groupShots = async () => groups;
  useStore.setState({ toast: null, settings: { ...state().settings, stacks: folded, stackTimelapse: folded, stackSeries: folded, keepSelectionOnFilter: false } });
  await state().openFolder(folder);
  const check = (sizes, selected) => {
    const cells = visibleEntries(state());
    assert.deepEqual(cells.map((cell) => cell.members.length), sizes);
    assert.deepEqual(framesOf(cells, state().selection).map((it) => it.id).sort(), selected.map(id));
  };
  const reopen = async () => {
    const before = saves.length;
    await advance(300);
    assert.ok(saves.length > before, "changing stack display must trigger an autosave");
    const saved = structuredClone(saves.at(-1).session);
    api.loadSession = async () => saved;
    await state().openFolder(folder);
  };
  return { check, reopen, advance, select: (...indices) => state().select(indices.map(id)), toggle: (first) => state().toggleStack(id(first)) };
}

test("time-lapse folding works alone and keeps the same batch targets as other switches change", async (t) => {
  const { check, select, reopen, advance } = await stackGrid(t, false, ["burst", "bracket", "timelapse"]);
  const frames = [4, 5, 6];
  select(...frames);
  await advance(300);
  state().setSettings({ stackTimelapse: true });
  check([1, 1, 1, 1, 3], frames);
  await reopen();
  check([1, 1, 1, 1, 3], frames);
  state().setSettings({ stacks: true });
  check([2, 1, 1, 3], frames);
  state().setSettings({ stackSeries: true });
  check([2, 2, 3], frames);
  state().setSettings({ stackTimelapse: false });
  check([2, 2, 1, 1, 1], frames);
  select(5);
  state().setSettings({ stackTimelapse: true });
  check([2, 2, 1, 1, 1], [5]);
  assert.equal(state().toast?.text, "stackSelection");
});

test("clearing a filter does not add a hidden time-lapse frame to the selection", async (t) => {
  const { check, select } = await stackGrid(t, false, ["timelapse"]);
  state().setSettings({ stackTimelapse: true, keepSelectionOnFilter: true });
  useStore.setState({ later: { "1.jpg": 1, "2.jpg": 1 } });
  state().setFilter("later");
  select(1);
  check([2], [1, 2]);
  state().setFilter("all");
  check([1, 1, 1], [1, 2]);
});

test("#32 burst and series switches are independent and keep whole selections through a reload", async (t) => {
  const { check, select, reopen, advance } = await stackGrid(t);
  select(0, 4, 6);
  const whole = [0, 1, 4, 5, 6, 7];
  check([2, 2, 2, 2], whole);
  await advance(300);
  state().setSettings({ stacks: false });
  check([1, 1, 1, 1, 2, 2], whole);
  await reopen();
  check([1, 1, 1, 1, 2, 2], whole);
  state().setSettings({ stackSeries: false });
  check([1, 1, 1, 1, 1, 1, 1, 1], whole);
  state().setSettings({ stacks: true });
  check([2, 2, 1, 1, 1, 1], whole);
});

test("#32 manually expanding a selected burst keeps every frame and folding a partial selection stays safe", async (t) => {
  const { check, select, toggle, advance, reopen } = await stackGrid(t);
  select(0);
  await advance(300);
  toggle(0);
  check([1, 1, 2, 2, 2], [0, 1]);
  assert.equal(state().toast, null);
  await reopen();
  check([1, 1, 2, 2, 2], [0, 1]);
  select(1);
  toggle(0);
  check([1, 1, 2, 2, 2], [1]);
  assert.equal(state().toast?.text, "stackSelection");
  select(0, 1);
  toggle(0);
  check([2, 2, 2, 2], [0, 1]);
});

test("#32 re-enabling grouping leaves only partially selected groups open, even with filter retention off", async (t) => {
  const { check, select, advance, reopen } = await stackGrid(t, false);
  const selected = [1, 2, 3, 5, 6, 7];
  select(...selected);
  await advance(300);
  state().setSettings({ stacks: true });
  check([1, 1, 2, 1, 1, 1, 1], selected);
  assert.equal(state().toast?.text, "stackSelection");
  const burstNotice = state().toast.id;
  state().setSettings({ stackSeries: true });
  assert.equal(state().toast?.text, "stackSelection");
  assert.notEqual(state().toast.id, burstNotice);
  check([1, 1, 2, 1, 1, 2], selected);
  await reopen();
  check([1, 1, 2, 1, 1, 2], selected);
});

test("editor extensions normalize pasted lists, distinguish file names from paths, and forget removed apps", async () => {
  const { parseExtensions, normalizeEditors, editorForFile } = await import("../src/lib/editorRules.ts");
  assert.deepEqual(parseExtensions(" .NEF, *.arw；dng、NEF  3FR "), ["nef", "arw", "dng", "3fr"]);
  for (const bad of ["*.jpg, *", "photo.dng", "../IMG", ".", "C:\\folder"]) assert.equal(parseExtensions(bad), null);
  const original = { editor: "A", editors: ["B"], editorByExtension: { ".NEF": "B", png: "Missing" } };
  const saved = normalizeEditors(original);
  assert.deepEqual(saved, { editor: "A", editors: ["A", "B"], editorByExtension: { nef: "B" } });
  assert.equal(editorForFile("C:\\c.f\\IMG.v2.NeF", saved), "B");
  for (const path of ["dir.nef/shot", "x.nef.jpg", "shot.", "a.constructor"]) assert.equal(editorForFile(path, saved), "A");
  assert.deepEqual(normalizeEditors({ ...saved, editors: ["A"] }).editorByExtension, {});
});

test("external editing chooses the file of each pair before matching, with one batch per editor", async () => {
  const { editorBatches, editorFile } = await import("../src/lib/editorRules.ts");
  const items = [
    { id: "a.ARQ", paths: ["a.ARQ", "a.heic", "a.JPEG"] },
    { id: "b.jpg", paths: ["b.jpg", "b.fff"] },
    { id: "c.dng", paths: ["c.dng"] },
    { id: "d.png", paths: ["d.png"] },
  ];
  const s = { editor: "A", editors: ["A", "B", "C"], editorByExtension: { arq: "B", fff: "B", jpeg: "C", jpg: "C" } };
  assert.deepEqual([...editorBatches(items, { ...s, editorRaw: true })], [["B", ["a.ARQ", "b.fff"]], ["A", ["c.dng", "d.png"]]]);
  assert.deepEqual([...editorBatches(items, s)], [["C", ["a.JPEG", "b.jpg"]], ["A", ["c.dng", "d.png"]]]);
  assert.deepEqual([...editorBatches(items, s, "B")], [["B", ["a.JPEG", "b.jpg", "c.dng", "d.png"]]]);
  assert.equal(editorFile({ id: "c.x3f", paths: ["c.x3f", "c.jxl"] }, false), "c.jxl");
  assert.equal(editorFile({ id: "a.nef", paths: ["a.nef", "a.dng"] }, false), "a.nef");
});

test("a failed editor does not cancel another app or send its files to a fallback", async (t) => {
  const { editIn } = await import("../src/lib/editor.ts");
  const previous = state();
  t.after(() => useStore.setState(previous));
  const calls = [], failures = [];
  t.mock.method(api, "openWith", async (paths, program) => {
    calls.push([program, paths]);
    if (program === "Missing.app") throw Error("offline");
  });
  useStore.setState({ info: { mobile: false }, notify: (msg) => failures.push(msg), settings: {
    ...previous.settings, lang: "en", editor: "Default.app", editors: ["Missing.app", "Default.app"], editorByExtension: { jpg: "Missing.app" },
  } });
  await editIn([photo(0), { id: "a.dng", paths: ["a.dng"] }]);
  assert.deepEqual(calls, [["Missing.app", [photo(0).id]], ["Default.app", ["a.dng"]]]);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /Missing/);
});

test("failed local save blocks quit and update until retry, pending share alone does not", async (t) => {
  setup(t);
  await state().openFolder(folder);
  state().setSettings({ localOnly: true });
  let installed = false;
  api.updateInstall = async () => { installed = true; };
  api.saveSession = async () => ({ sessionFailed: true });
  await assert.rejects(state().flushEdits());
  useStore.setState({ update: { phase: "ready", offer: { version: "1.2.3", ready: true } } });
  await state().installUpdate();
  assert.equal(installed, false);
  api.saveSession = async () => { throw new Error("disk full"); };
  await assert.rejects(state().flushEdits());
  api.saveSession = async () => null;
  await state().flushEdits();
  assert.equal(state().syncState, "saved");
  state().setSettings({ localOnly: false });
  api.saveSession = async () => ({ resultsPending: true });
  await state().flushEdits();
  assert.equal(state().syncState, "resultsPending");
});

test("align clocks uses the displayed burst cover, not the cell ID", async (t) => {
  const { advance } = setup(t);
  const ids = [0,1,2].map(i => photo(i).id);
  api.scanFolder = async () => [0,1,2].map(photo);
  api.groupShots = async () => [{ kind: "burst", ids: ids.slice(0, 2) }];
  state().setSettings({ stacks: true });
  await state().openFolder(folder);
  await advance(500);
  const [a,b,c] = ids;
  useStore.setState({stacks:[{kind:"burst",ids:[a,b]}],stackOf:{[a]:[0,0],[b]:[0,1]},expanded:[],ratings:{[b]:5},
    dates:{[a]:"2026-01-01 10:00:00",[b]:"2026-01-01 10:00:03",[c]:"2026-01-01 10:00:05"},
    cameras:{[a]:"A",[b]:"A",[c]:"B"},clocks:{},filter:"all",starFilter:[]});
  state().alignClocks([a,c]);
  assert.deepEqual(state().clocks,{B:-2});
});

test("returning from a later photo keeps the selected folded burst", async (t) => {
  const { select, check } = await stackGrid(t);
  useStore.setState({ later: { "0.jpg": 1, "1.jpg": 1 } });
  state().setFilter("later");
  select(0);
  check([2], [0,1]);
  state().openViewer(photo(0).id);
  state().closeViewer();
  check([2], [0,1]);
});

test("a late listing cannot replace a newer visit to the same tab", async (t) => {
  const { advance } = setup(t);
  const slow = Promise.withResolvers();
  let listings = 0;
  api.scanFolder = async (path) => path === folder && !listings++ ? slow.promise : [photo(1)];
  const old = state().openFolder(folder);
  await advance(0);
  await state().openFolder("/other");
  await state().openFolder(folder);
  state().select([photo(1).id]);
  slow.resolve([photo(0)]);
  await old;
  assert.deepEqual(state().items.map((item) => item.id), [photo(1).id]);
  assert.deepEqual(state().selection, [photo(1).id]);
});

test("changing tabs settles pending exposure before taking the old snapshot", async (t) => {
  const { advance, saves } = setup(t);
  const { unsettledEdits } = await import("../src/lib/store.ts");
  await state().openFolder(folder);
  const finish = () => state().setExposure([photo(0).id], 0.7);
  unsettledEdits.add(finish);
  t.after(() => unsettledEdits.delete(finish));
  const before = saves.length;
  await state().openFolder("/other");
  await advance(0);
  assert.equal(saves[before].session.exposures["0.jpg"], 0.7);
  assert.equal(state().exposures["0.jpg"], undefined);
});

test("an inactive tab's failed local save survives reopening and blocks quit until retried", async (t) => {
  const { advance } = setup(t);
  state().setSettings({ localOnly: true });
  await state().openFolder(folder);
  state().setExposure([photo(0).id], 1.2);
  let broken = true;
  let restored;
  api.saveSession = async (path, session, dirs) => {
    assert.equal(dirs, null);
    if (path === folder) {
      if (broken) return { sessionFailed: true };
      restored = session.exposures?.["0.jpg"];
    }
    return null;
  };
  await state().openFolder("/other");
  await advance(0);
  assert.equal(state().alert?.text, "sessionFailed");
  await assert.rejects(state().flushEdits());
  await state().openFolder(folder);
  assert.equal(state().exposures["0.jpg"], 1.2);
  state().closeFolder();
  await advance(0);
  await assert.rejects(state().flushEdits());
  broken = false;
  await state().flushEdits();
  assert.equal(restored, 1.2);
});

test("the language registry picks supported tags and ignores unknown preferences", async () => {
  const { locales, resolveLang, languageOptions, languageSetting } = await import("../src/lib/locales/registry.ts");
  assert.equal(resolveLang("zh", ["en-US"]), "zh");
  assert.equal(resolveLang("auto", ["zh-Hant-TW"]), "zh");
  assert.equal(resolveLang("auto", ["xx", "ZH_hans"]), "zh");
  assert.equal(resolveLang("auto", ["en-GB", "zh"]), "en");
  assert.equal(resolveLang("auto", ["de-AT", "en"]), "de");
  assert.equal(resolveLang("auto", ["xx"]), "en");
  assert.equal(resolveLang("auto", []), "en");
  for (const bad of ["constructor", "toString", "uninstalled", null, 1]) assert.equal(languageSetting(bad), "auto");
  assert.deepEqual(languageOptions.map((option) => option.value), Object.keys(locales));
  for (const [id, locale] of Object.entries(locales)) {
    assert.equal(resolveLang("auto", [id]), id);
    assert.ok(locale.name && locale.html && locale.format);
    assert.doesNotThrow(() => new Intl.DateTimeFormat(locale.format));
    for (const key of ["about", "quit", "hide"]) assert.match(locale.messages.nativeMenu[key], /\{app\}/);
  }
});

test("German regional preferences, RAW storage messages and camera values", async () => {
  const { locales, resolveLang, stringsFor } = await import("../src/lib/locales/registry.ts");
  const t = stringsFor("de");
  assert.equal(resolveLang("auto", ["DE_ch", "en"]), "de");
  assert.equal(resolveLang("de", ["zh"]), "de");
  assert.equal(locales.de.documents, "en");
  assert.equal(t.nativeMenu.file, "Ablage");
  assert.equal(t.localizeCameraValue("Daylight"), "Tageslicht");
  for (const key of ["rawSidecar", "rawSidecarHint", "writeStarsSidecarHint"]) {
    assert.ok(t[key] && t[key] !== stringsFor("en")[key], key);
  }
  for (const { messages } of Object.values(locales)) {
    for (const value of ["Maker 4", "__proto__", "constructor", "toString"]) {
      assert.equal(messages.localizeCameraValue(value), value);
    }
  }
});

test("a partial pack falls back per nested label, formatter and indexed list", async () => {
  const { stringsFor, withEnglishFallback } = await import("../src/lib/locales/registry.ts");
  const en = stringsFor("en");
  const custom = withEnglishFallback({
    actions: { copy: "Test copy" },
    exportText: { modes: { jpeg: "Test export" } },
    guideNames: ["Test guide"],
    nativeMenu: { file: "Test file" },
    photos: (n) => "Test " + n,
  });
  assert.equal(custom.actions.copy, "Test copy");
  assert.equal(custom.actions.help, en.actions.help);
  assert.equal(custom.nativeMenu.file, "Test file");
  assert.equal(custom.nativeMenu.about, en.nativeMenu.about);
  assert.equal(custom.exportText.modes.jpeg, "Test export");
  assert.equal(custom.exportText.modes.copy, en.exportText.modes.copy);
  assert.equal(custom.exportText.summary(2, 4), en.exportText.summary(2, 4));
  assert.deepEqual(custom.guideNames, ["Test guide", ...en.guideNames.slice(1)]);
  assert.equal(custom.photos(3), "Test 3");
  assert.notEqual(en.photos(3), "Test 3");
  assert.equal(en.actions.copy, "Copy image");
});

test("bundled languages have a matching shape including export and native menus", async () => {
  const { locales, stringsFor } = await import("../src/lib/locales/registry.ts");
  function check(a, b, path) {
    assert.equal(typeof b, typeof a, path);
    if (typeof a !== "object") return;
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), path);
    for (const key of Object.keys(a)) check(a[key], b[key], path + "." + key);
  }
  for (const [id, pack] of Object.entries(locales)) check(stringsFor("en"), pack.messages, id);
});

test("RAW clipping uses the same localized percentages for totals and RGB channels", async () => {
  const { stringsFor } = await import("../src/lib/locales/registry.ts");
  for (const lang of ["de", "en", "zh"]) {
    const t = stringsFor(lang);
    const expected = lang === "de"
      ? ["0,0 %", "0,04 %", "0,1 %", "1,2 %", "100,0 %"]
      : ["0.0%", "0.04%", "0.1%", "1.2%", "100.0%"];
    for (const [i, pct] of [0, 0.04, 0.1, 1.2, 100].entries()) {
      assert.equal(t.rawPercent(pct), expected[i], lang);
      if (pct > 0) assert.ok(t.rawClipped(pct).endsWith(expected[i]), lang);
    }
    assert.ok(t.rawClipped(0).endsWith(lang === "de" ? "0,00 %" : "0.00%"));
    assert.ok(t.rawCrushed(1.2).endsWith(expected[3]));
  }
});
