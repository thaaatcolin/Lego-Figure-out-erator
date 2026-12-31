/** Build a file:// edition from the same sources as the site. All CAD examples,
 * styles, workers, OpenCascade and exporters must travel with the HTML. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { build } from "vite";

const workers = new Set();
const { output } = await build({
  configFile: false, base: "./", assetsInclude: ["**/*.bin"], logLevel: "error",
  plugins: [{
    name: "offline-workers",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith(".ts") || !code.includes("new Worker(")) return;
      const imports = [];
      const body = code.replace(/new Worker\(new URL\("([^"]+\.worker\.ts)", import\.meta\.url\), \{ type: "module" \}\)/g, (_, path) => {
        const name = "OfflineWorker" + imports.length;
        workers.add(path);
        imports.push('import ' + name + ' from "' + path + '?worker&inline";');
        return "new " + name + "()";
      });
      return imports.join("\n") + "\n" + body;
    },
  }],
  worker: { format:"iife" },
  build: {
    write:false, modulePreload:false, target:"es2022", cssCodeSplit:false, assetsInlineLimit:32_000_000,
    rolldownOptions: { output: { codeSplitting:false } },
  },
});
assert.equal(workers.size,2,"Both workers must be inlined");
const scripts = output.filter(file => file.type === "chunk");
assert.equal(scripts.length,1);
assert.equal(scripts[0].imports.length + scripts[0].dynamicImports.length,0);
assert.equal(output.length,3,"Unexpected external asset");
const css = output.find(f => f.fileName.endsWith(".css")).source;
const code = scripts[0].code.replace(/<\/script/gi,"<\\/script");
const html = output.find(f => f.fileName === "index.html").source
  .replace(/<link[^>]*fonts\.googleapis[^>]*>/g, "")
  .replace(/<a id="offline_link"[^>]*>[^<]*<\/a>/, "")
  .replace(/<script type="module"[^>]+src="[^"]+"><\/script>/, () => '<script type="module">' + code + "</script>")
  .replace(/<link rel="stylesheet"[^>]*>/, () => "<style>" + css + "</style>");
assert(!html.includes("./assets/") && html.includes("<style>") && html.includes("data:image/svg+xml"), "Expected inline script, styling and banner");
mkdirSync("dist",{ recursive:true });
writeFileSync("dist/Figure-out-erato.html",html);
console.log("Offline app · dist/Figure-out-erato.html · " + (Buffer.byteLength(html)/1e6).toFixed(1) + " MB");
