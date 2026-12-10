// After Effects self-test launcher. Run via File > Scripts > Run Script File...
// Loads the built host bundle, runs FigmaToAE.selfTest(), and writes the JSON result to your Desktop.
// (Plain ES3: this file is also checked by the ES3 gate.)
(function () {
  var self = new File($.fileName);
  var bundle = new File(self.parent.parent.fsName + "/cep/host/index.jsx");
  if (!bundle.exists) {
    alert("Built host script not found:\n" + bundle.fsName + "\n\nRun 'npm run build' first.");
    return;
  }
  $.evalFile(bundle);
  var result = FigmaToAE.selfTest();
  var out = new File(Folder.desktop.fsName + "/figma-to-ae-selftest.json");
  out.encoding = "UTF-8";
  if (out.open("w")) {
    out.write(result);
    out.close();
    alert("Self-test written to:\n" + out.fsName);
  } else {
    alert("Could not write the result file.\nEnable Edit > Preferences > Scripting & Expressions > 'Allow Scripts to Write Files and Access Network'.\n\n" + result.substring(0, 800));
  }
})();
