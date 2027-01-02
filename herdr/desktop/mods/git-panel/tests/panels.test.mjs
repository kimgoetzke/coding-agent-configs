import { test } from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view, events } from "./mod-view.mjs";

function fixture(panel = "prs") {
  const values = new Map(), files = new Map(), calls = [], messages = {};
  const data = { active: panel, visible: true, focus: { pane: "p", tab: "a", terminal: "t" } };
  const children = ["changes", "prs", "branches"].map(id => ({
    id, content: { mod: "git-panel", props: id === "changes" ? { bare: true } : { panel: id } },
  }));
  const host = {
    appHome: () => "/herdr", readTextFile: async path => files.get(path) ?? null,
    localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) },
    layout: () => ({ hidden: !data.visible, children: [{ type: "stack", id: "panel-body", active: data.active, children }] }),
    props: () => children.find(c => c.id === panel).content.props,
    checking: () => false, focused: () => data.focus, spaces: () => [{ id: "s", active: true, folder: "/wrong", tabs: [{ id:"a", active:true }] }],
    panes: () => [{ tab:"a", terminal:"t", pane:"p", cwd:"/project", branch:"main" }, { tab:"a", terminal:null, pane:"d", mod:"git-diff" }],
    shared: k => messages[k], setShared: (k,v) => { messages[k] = v; },
    run: (cmd,args) => calls.push([cmd,args]),
  };
  return { values, files, host, data, calls, messages, children };
}

test("each stack slot initialises only its view and privately imports legacy data once", async () => {
  for (const [panel, old, key, value] of [["prs","pr-panel","drafts",'{"thread":"hello"}'],["branches","branches-panel","deleted",'{"folder":"/work","branches":[]}']]) {
    const { values, files, host, messages } = fixture(panel);
    const path = "/herdr/data/" + old + "/store.json";
    files.set(path, JSON.stringify({ [key]: value, state:"closed", unknown:"ignore" }));
    const { cx, settle } = events();
    cx.timer.after = (_ms, fn) => fn(cx);
    const child = class { init() { this.saved = values.get(key); } render() { return this.saved; } };
    const mount = async () => {
      const mod = view(new URL("../main.js", import.meta.url), { ...host, PullRequests: panel === "prs" ? child : null, BranchesPanel: panel === "branches" ? child : null });
      mod.init({},cx);
      await settle();
      return mod.render(cx);
    };
    assert.equal(await mount(),value);
    assert.equal(values.get("state"),panel === "prs" ? "closed" : undefined);
    assert.equal(values.has("unknown"),false);
    assert.deepEqual(messages,{});
    values.delete(key);
    assert.equal(await mount(), undefined, "cleared items must not return");
    assert.equal(JSON.parse(files.get(path))[key], value);
  }
});

const panels = (h) => functionsFrom(new URL("../panels.js", import.meta.url), {...h.host},
  ["panelPlace", "panelShown", "location", "shareChoices", "visible"]);

test("a secondary picker changes the checkout once and ignores an old menu", () => {
  const h = fixture("prs");
  const api = functionsFrom(new URL("../panels.js", import.meta.url), h.host, ["panelPlace", "pickerTarget", "selectRepo"]);
  const target = api.pickerTarget("prs");
  // The popup host can serialise prop keys in a different order.
  api.selectRepo({ place: target.place, ...target }, { root: "/nested", kind: "inside" });
  assert.equal(api.panelPlace().folder, "/nested");
  api.selectRepo(target, { root: "/stale", kind: "inside" });
  assert.equal(api.panelPlace().folder, "/nested");
  const other = api.pickerTarget("prs");
  h.data.active = "branches";
  api.selectRepo(other, { root: "/project", kind: "here" });
  assert.equal(api.panelPlace().folder, "/nested");
});

test("sharing a mod does not make hidden stack children visible", () => {
  const h = fixture(), api = panels(h);
  for (const name of ["changes","prs","branches"]) {
    h.data.active = name;
    assert.deepEqual(h.children.filter(c => api.panelShown(c.id)).map(c => c.id), [name]);
    assert.equal(api.visible(),name === "changes");
  }
  h.data.visible = false;
  assert.ok(h.children.every(c => !api.panelShown(c.id)));
  assert.equal(api.visible(),false);
});

test("selected worktree survives editor focus and is never reused in another tab or on a docked machine", () => {
  const h = fixture();
  h.host.panes = () => [
    { tab:"a", pane:"a1", terminal:"t1", cwd:"/one", branch:"wrong" },
    { tab:"a", pane:"p", terminal:"t", cwd:"/project", branch:"main" },
    { tab:"a", pane:"d", terminal:null, mod:"git-diff" },
    { tab:"b", pane:"p2", terminal:"t2", cwd:"/other", branch:"test" },
  ];
  const api = panels(h);
  api.shareChoices({[JSON.stringify(api.location())]:"/project/sub"});
  assert.equal(api.panelPlace().folder,"/project/sub");
  assert.equal(api.panelPlace().branch,null, "not the parent repo's branch");
  h.data.focus = { tab:"a", pane:"d" };
  assert.equal(api.panelPlace().folder,"/project/sub");
  h.data.focus = { tab:"b", pane:"p2", terminal:"t2" };
  assert.equal(api.panelPlace().folder,"/other");
  h.data.focus = { tab:"a", pane:null, terminal:"remote/t", cwd:"/project" };
  assert.equal(api.panelPlace().machine,"remote");
  assert.equal(api.panelPlace().folder,"/project");
});

test("only concurrent identical local GitHub reads coalesce; a write invalidates pending answers",async () => {
  const calls = [], query = ["api","graphql","-f","query=query{viewer{login}}"];
  const api = functionsFrom(new URL("../github-local.js",import.meta.url),{
    exec: async (cmd,args,opts) => { calls.push([cmd,args,opts]); return { code:0, stdout:"{}" }; }
  }, ["localGh"]);
  await Promise.all([api.localGh(query),api.localGh(query),api.localGh([...query,"-f","after=two"])]);
  assert.equal(calls.length,2);
  await api.localGh(query);
  assert.equal(calls.length,3,"don't keep old merge evidence");
  const write = ["api","graphql","-f","query=mutation{}"];
  await Promise.all([api.localGh(query),api.localGh(write,{write:true}),api.localGh(write,{write:true}),api.localGh(query)]);
  assert.equal(calls.length,7);
  assert.ok(calls.every(([cmd,,opts])=>cmd==="gh" && !opts?.on));
});

test("PR numbers target their actual repository and fall back to web outside github.com", () => {
  const h = fixture("changes"), web = [], cx = { open_url:url=>web.push(url) };
  const { openPull } = functionsFrom(new URL("../panels.js",import.meta.url),h.host,["openPull"]);
  openPull({number:17,url:"https://github.com/base/repo/pull/17"},cx);
  const ask = h.messages["pr-panel.open"];
  assert.equal(ask.repo,"base/repo");
  assert.equal(ask.number,17);
  assert.equal(ask.space,"s");
  openPull({number:17,url:"https://enterprise.example/base/repo/pull/17"},cx);
  openPull({number:17,url:"file:///etc/passwd"},cx);
  assert.deepEqual(web,["https://enterprise.example/base/repo/pull/17"]);
  assert.equal(ask,h.messages["pr-panel.open"]);
});

test("PR requests show exact revisions and thread side on this tab only", () => {
  const h = fixture();
  const { openReview } = functionsFrom(new URL("../panels.js",import.meta.url),h.host,["openReview"]);
  const r = {root:"/project",on:null,tab:"a",from:"a".repeat(40),to:"b".repeat(40),path:"lib/a",side:"left",line:77,url:"https://github.com/a/b/pull/3"};
  assert.equal(openReview({...r,tab:"b"}),false);
  assert.equal(openReview(r),true);
  const request = h.messages["git-diff.open"];
  assert.deepEqual({...request.source},{kind:"compare",from:r.from,to:r.to});
  assert.deepEqual({...request.review},{side:"left",line:77,url:r.url});
  assert.equal(request.path,"lib/a");
  assert.deepEqual(h.calls.map(([op])=>op),["pane.focus","git-diff.focus"]);
});

test("Branches hands one action to Changes, pinned to the original checkout and tab", () => {
  const h = fixture("branches");
  const api = functionsFrom(new URL("../panels.js",import.meta.url),h.host,["branchAction","takeBranchAction","matchesBranchAction"]);
  const r = { folder:"/project", machine:null, action:"switch", name:"topic", oid:"a".repeat(40) };
  api.branchAction(r);
  assert.equal(h.calls[0][0],"layout.select");
  assert.equal(h.calls[0][1].child,"changes");
  h.data.active = "changes";
  assert.equal(api.takeBranchAction("/other",null),null, "a different checkout cannot intercept a switch");
  const action = api.takeBranchAction("/project",null);
  assert.equal(action.name,"topic");
  assert.equal(api.takeBranchAction(),null);
  assert.ok(api.matchesBranchAction(action));
  h.data.focus = {tab:"elsewhere",pane:"p",terminal:"t"};
  assert.ok(!api.matchesBranchAction(action));
  h.data.focus = {tab:"a",pane:null,terminal:"other/t",cwd:"/project"};
  assert.ok(!api.matchesBranchAction(action));
});

test("a branch switch carries both expected ref tips and refuses a moved target", async () => {
  const h = fixture("changes"), requests = [];
  const main = view(new URL("../main.js",import.meta.url),{...h.host,git:{oid:s=>Boolean(s)}});
  const r = { tab:"a", space:"s", generation:0, at:Date.now(), folder:"/project", machine:null, action:"switch", name:"topic", oid:"a".repeat(40) };
  const tip = "b".repeat(40);
  Object.assign(main, { choice:{}, root:r.folder, on:null, status:{branch:"main",oid:tip}, heads:[{name:r.name,sha:tip,remote:"origin",upstream:"origin/topic"}],
    act: async req => requests.push(req) });
  await main.runBranchAction(r,{});
  assert.equal(requests.length,0);
  main.heads[0].sha = r.oid;
  main.choice = { [main.folder()]:"/other" };
  main.root = "/other";
  await main.runBranchAction(r,{});
  assert.equal(requests.length,0,"a different clone with matching tips cannot switch");
  main.root = r.folder;
  main.choice = {};
  await main.runBranchAction(r,{});
  assert.equal(requests.length,1);
  assert.equal(requests[0].op,"switch");
  assert.equal(requests[0].branch,"topic");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].expect)),{branch:"main",refs:[["HEAD",tip],["refs/heads/topic",r.oid]]});
});

test("remote navigation reads the remote tip; tracking pins it and HEAD", async () => {
  const h = fixture("changes"), requests = [], shown = [];
  const main = view(new URL("../main.js", import.meta.url), h.host);
  const r = { tab:"a", space:"s", generation:0, at:Date.now(), folder:"/project", machine:null,
    action:"show", kind:"remote", name:"origin/topic", oid:"a".repeat(40) };
  const tip = "b".repeat(40);
  Object.assign(main, { choice:{}, root:r.folder, on:null, status:{branch:"main",oid:tip}, heads:[],
    remotes:[{ name:r.name, branch:"topic", remote:"origin", sha:r.oid }],
    go: (sha, reveal) => shown.push([sha, reveal]), act: async req => requests.push(req) });
  await main.runBranchAction(r, {});
  assert.deepEqual(shown, [[r.oid, true]]);
  assert.equal(requests.length, 0);
  await main.runBranchAction({ ...r, action:"switch" }, {});
  assert.equal(requests[0].op, "track");
  assert.equal(requests[0].name, "refs/remotes/origin/topic");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].expect.refs)), [["HEAD",tip],["refs/remotes/origin/topic",r.oid]]);
});

test("new branch requests preserve the starting commit across the naming dialog", () => {
  const h = fixture("changes");
  const ops = functionsFrom(new URL("../ops.js",import.meta.url), { ...h.host, probe: () => null }, ["request", "take"]);
  const at = "a".repeat(40);
  ops.request({ op:"branch", root:"/project", name:"topic", at, go:true });
  assert.equal(ops.take(() => true).at, at);
  assert.equal(ops.take(() => true), null);
});

test("a second branch click supersedes an already consumed switch", () => {
  const h = fixture("branches");
  const api = functionsFrom(new URL("../panels.js",import.meta.url), h.host, ["branchAction","takeBranchAction","matchesBranchAction"]);
  const r = { folder:"/project", machine:null, action:"switch" };
  api.branchAction({...r, name:"first"});
  h.data.active = "changes";
  const first = api.takeBranchAction("/project", null);
  assert.ok(api.matchesBranchAction(first));
  h.data.active = "branches";
  api.branchAction({...r, name:"second"});
  h.data.active = "changes";
  const next = api.takeBranchAction("/project", null);
  assert.equal(api.matchesBranchAction(first), false);
  assert.ok(api.matchesBranchAction(next));
});

test("standalone copies cannot reset the Changes slot's checkout on start", () => {
  const h = fixture("changes"), api = panels(h), {cx} = events();
  const field = { new: () => ({ on(){}, value:()=>"", set_auto_grow(){} }) };
  Object.assign(cx, { focus_handle: () => ({}), bind_keys(){} });
  cx.timer.every = () => {};
  const choices = JSON.stringify({ [JSON.stringify(api.location())]:"/project/sub" });
  for (const props of [{bare:true}, {}, {bare:true, view:"refs"}]) {
    const main = view(new URL("../main.js",import.meta.url), {
      ...h.host, props:()=>props, keys:()=>[], app:()=>null, Rows:class {}, ScrollHandle:field, VirtualListScrollHandle:field,
      TextareaState:field, InputState:field, git:{parseStatus:()=>({})}, write:{kept:()=>({}),available:async()=>[]},
      nextCommand:()=>new Promise(()=>{}),
    });
    if (props.bare && !props.view) h.values.set("choice",choices);
    else h.values.clear();
    if (props.bare && !props.view) {
      api.shareChoices(JSON.parse(choices));
      h.values.set("choice", '{}'); // a sibling changed checkout while Changes was closed
    }
    main.init(props, cx);
    assert.equal(api.panelPlace().folder,"/project/sub");
  }
});

test("opening a diff does not reset the branch or change repository, even before Changes first opens", () => {
  const h = fixture("prs"), api = panels(h);
  assert.equal(api.panelPlace().branch,"main");
  h.data.focus = {tab:"a",pane:"d"};
  assert.equal(api.panelPlace().branch,"main");
  const chosen = { [JSON.stringify(api.location())]:"/project/nested" };
  api.shareChoices(chosen);
  assert.equal(panels(h).panelPlace().folder,"/project/nested","a cold PR view recovers the selection");
  api.shareChoices({});
  assert.equal(panels(h).panelPlace().folder,"/project");
});
