import { BUILDER_VERSION, buildTransfer } from "./build.ts";
import { selfTest } from "./selftest.ts";

// ExtendScript exposes its global object as $.global. The CEP panel calls these via evalScript.
$.global.FigmaToAE = {
  version: BUILDER_VERSION,
  buildTransfer: buildTransfer,
  selfTest: selfTest,
};
