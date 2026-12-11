// A strict in-memory model of the After Effects / ExtendScript objects the builder touches, run inside a
// node:vm context from which ES5 built-ins have been REMOVED, so the ES3 bundle is exercised in an
// environment at least as restrictive as ExtendScript.
//
// IMPORTANT: this mock encodes our ASSUMPTIONS about the AE DOM (match names, value shapes). Passing these
// tests proves the builder is consistent with those assumptions, not that After Effects behaves this way.
// That is verified on a real AE 2027 install by the Task 1 checklist.
import vm from "node:vm";
import fs from "node:fs";
import os from "node:os";
import { dirname } from "node:path";

export interface Sandbox {
  ctx: vm.Context;
  state: any;
  call(fn: string, ...args: unknown[]): any;
}

const HOST_FS = {
  exists: (p: string) => fs.existsSync(p),
  isDir: (p: string) => fs.existsSync(p) && fs.statSync(p).isDirectory(),
  size: (p: string) => (fs.existsSync(p) && fs.statSync(p).isFile() ? fs.statSync(p).size : -1),
  read: (p: string) => fs.readFileSync(p, "utf8"),
  write: (p: string, t: string) => {
    fs.mkdirSync(dirname(p), { recursive: true });
    fs.writeFileSync(p, t, "utf8");
  },
  rename: (p: string, newName: string) => {
    fs.renameSync(p, p.substring(0, p.lastIndexOf("/") + 1) + newName);
    return true;
  },
  remove: (p: string) => {
    fs.rmSync(p, { force: true });
    return true;
  },
  pngSize: (p: string) => {
    const b = fs.readFileSync(p);
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  },
  tmp: () => os.tmpdir().replace(/\\/g, "/"),
};

const MOCK_SETUP = `
var __state = { comps: [], undoOpen: 0, undoMax: 0, undoNames: [], footage: [], failOn: null };
var $ = { global: this, version: "12.0-mock", os: "Mock OS", engineName: "mock" };

function File(path) { this.path = String(path).replace(/\\\\/g, "/"); this.encoding = ""; this._mode = null; this._buf = ""; }
File.prototype.open = function (mode) { this._mode = mode; if (mode === "r") return __fs.exists(this.path); this._buf = ""; return true; };
File.prototype.read = function () { return __fs.read(this.path); };
File.prototype.write = function (t) { this._buf += t; return true; };
File.prototype.close = function () { if (this._mode === "w") __fs.write(this.path, this._buf); this._mode = null; return true; };
File.prototype.remove = function () { return __fs.remove(this.path); };
File.prototype.rename = function (n) { var ok = __fs.rename(this.path, n); if (ok) this.path = this.path.substring(0, this.path.lastIndexOf("/") + 1) + n; return ok; };
Object.defineProperty(File.prototype, "exists", { get: function () { return __fs.exists(this.path) && !__fs.isDir(this.path); } });
Object.defineProperty(File.prototype, "length", { get: function () { return __fs.size(this.path); } });
Object.defineProperty(File.prototype, "fsName", { get: function () { return this.path; } });

function Folder(path) { this.path = String(path).replace(/\\\\/g, "/"); }
Object.defineProperty(Folder.prototype, "exists", { get: function () { return __fs.isDir(this.path); } });
Folder.temp = { fsName: __fs.tmp() };

function ImportOptions(file) { this.file = file; }

function Prop(matchName, value, kind) { this.matchName = matchName; this.value = value; this.kind = kind; this.name = matchName; }
Prop.prototype.setValue = function (v) {
  var k = this.kind;
  if (k === "num") { if (typeof v !== "number" || !isFinite(v)) throw new Error("mock: " + this.matchName + " expects a finite number"); }
  else { var n = k === "color" ? 4 : (k === "vec2or3" ? -1 : 2);
    if (Object.prototype.toString.call(v) !== "[object Array]") throw new Error("mock: " + this.matchName + " expects an array");
    if (k === "vec2or3") { if (v.length !== 2 && v.length !== 3) throw new Error("mock: " + this.matchName + " expects 2 or 3 numbers"); }
    else if (v.length !== n) throw new Error("mock: " + this.matchName + " expects " + n + " numbers");
    for (var i = 0; i < v.length; i++) if (typeof v[i] !== "number" || !isFinite(v[i])) throw new Error("mock: " + this.matchName + " has a non-finite value");
  }
  this.value = v;
};

var ADDABLE = { "ADBE Root Vectors Group": ["ADBE Vector Group"], "ADBE Vectors Group": ["ADBE Vector Shape - Rect", "ADBE Vector Graphic - Fill"] };
function Group(matchName) { this.matchName = matchName; this.name = matchName; this.children = []; }
Group.prototype.property = function (k) {
  if (typeof k === "number") return this.children[k - 1] || null;
  for (var i = 0; i < this.children.length; i++) if (this.children[i].matchName === k) return this.children[i];
  return null;
};
Group.prototype.addProperty = function (mn) {
  var allowed = ADDABLE[this.matchName]; var ok = false;
  if (allowed) for (var i = 0; i < allowed.length; i++) if (allowed[i] === mn) ok = true;
  if (!ok) throw new Error("mock: cannot add '" + mn + "' to '" + this.matchName + "'");
  var g = new Group(mn);
  if (mn === "ADBE Vector Group") { g.children.push(new Group("ADBE Vectors Group")); g.children.push(new Group("ADBE Vector Transform Group")); }
  if (mn === "ADBE Vector Shape - Rect") { g.children.push(new Prop("ADBE Vector Rect Size", [100, 100], "vec2")); g.children.push(new Prop("ADBE Vector Rect Position", [0, 0], "vec2")); g.children.push(new Prop("ADBE Vector Rect Roundness", 0, "num")); }
  if (mn === "ADBE Vector Graphic - Fill") { g.children.push(new Prop("ADBE Vector Fill Color", [1, 0, 0, 1], "color")); g.children.push(new Prop("ADBE Vector Fill Opacity", 100, "num")); }
  this.children.push(g); return g;
};
function transformGroup(pos, anchor) {
  var t = new Group("ADBE Transform Group");
  t.children.push(new Prop("ADBE Anchor Point", anchor, "vec2or3")); t.children.push(new Prop("ADBE Position", pos, "vec2or3"));
  t.children.push(new Prop("ADBE Scale", [100, 100, 100], "vec2or3")); t.children.push(new Prop("ADBE Rotate Z", 0, "num")); t.children.push(new Prop("ADBE Opacity", 100, "num"));
  return t;
}
function Layer(comp, kind, name, anchor) { this.name = name; this.kind = kind; this.comp = comp; this.children = [];
  if (kind === "shape") this.children.push(new Group("ADBE Root Vectors Group"));
  this.children.push(transformGroup([0, 0], anchor)); }
Layer.prototype.property = Group.prototype.property;
function CompItem() {}
CompItem.prototype.saveFrameToPng = undefined;

var app = {
  version: "27.0-mock", buildName: "mock", buildNumber: "0",
  preferences: { getPrefAsLong: function () { return 1; } },
  beginUndoGroup: function (n) { __state.undoOpen++; if (__state.undoOpen > __state.undoMax) __state.undoMax = __state.undoOpen; __state.undoNames.push(n); },
  endUndoGroup: function () { __state.undoOpen--; },
  project: {
    items: { addComp: function (name, w, h, pa, dur, fps) {
      if (__state.failOn === "addComp") throw new Error("mock: addComp failed");
      if (w < 4 || h < 4 || w > 30000 || h > 30000) throw new Error("mock: invalid comp size");
      var comp = { name: name, width: w, height: h, pixelAspect: pa, duration: dur, frameRate: fps, layerList: [] };
      comp.layers = {
        addShape: function () { if (__state.failOn === "addShape") throw new Error("mock: addShape failed"); var l = new Layer(comp, "shape", "Shape Layer " + (comp.layerList.length + 1), [0, 0]); comp.layerList.push(l); return l; },
        add: function (item) { var l = new Layer(comp, "footage", item.name, [item.width / 2, item.height / 2]); l.source = item; l.children[0].children[1].value = [comp.width / 2, comp.height / 2]; comp.layerList.push(l); return l; }
      };
      __state.comps.push(comp); return comp; } },
    importFile: function (io) { var wh = __fs.pngSize(io.file.path); var item = { name: io.file.path.substring(io.file.path.lastIndexOf("/") + 1), width: wh[0], height: wh[1], path: io.file.path }; __state.footage.push(item); return item; }
  }
};
`;

const STRIP_ES5 = `
(function () {
  var A = Array.prototype, O = Object;
  var names = ["map","forEach","filter","reduce","reduceRight","some","every","indexOf","lastIndexOf"];
  for (var i = 0; i < names.length; i++) delete A[names[i]];
  var onames = ["keys","create","getPrototypeOf","getOwnPropertyNames","getOwnPropertyDescriptor","defineProperty","defineProperties","freeze","seal","isFrozen","assign","entries","values","fromEntries"];
  for (var j = 0; j < onames.length; j++) delete O[onames[j]];
  delete Array.isArray; delete Array.from; delete Array.of;
  delete String.prototype.trim; delete Function.prototype.bind; delete Date.now;
  delete Number.isInteger; delete Number.isFinite; delete Number.isNaN;
  delete this.JSON; delete this.Promise; delete this.Map; delete this.Set; delete this.Symbol; delete this.WeakMap;
}).call(this);
`;

export function createSandbox(bundle: string, opts: { stripEs5?: boolean } = {}): Sandbox {
  const ctx = vm.createContext({ __fs: HOST_FS });
  vm.runInContext(MOCK_SETUP, ctx);
  if (opts.stripEs5 !== false) vm.runInContext(STRIP_ES5, ctx);
  vm.runInContext(bundle, ctx, { filename: "ae-builder-bundle.jsx" });
  const state = vm.runInContext("__state", ctx);
  return {
    ctx,
    state,
    call(fn: string, ...args: unknown[]) {
      (ctx as any).__args = args;
      return vm.runInContext(`FigmaToAE.${fn}.apply(null, __args)`, ctx);
    },
  };
}
