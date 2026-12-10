// Minimal ambient declarations for the ExtendScript / After Effects host objects this package touches.
// Deliberately `any`: the full DOM is large and a typings package is a later decision (see ADR-003).
declare const app: any;
declare const $: any;
declare const File: any;
declare const Folder: any;
declare const ImportOptions: any;
declare const CompItem: any;
declare const Layer: any;
declare const TextDocument: any;
