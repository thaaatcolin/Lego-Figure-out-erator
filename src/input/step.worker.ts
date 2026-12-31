import start_occt from "occt-import-js";
import wasm_url from "occt-import-js/dist/occt-import-js.wasm?url";
import { from_step_meshes } from "./scene";
import { read_cad } from "./planar_step";

/** Use a fresh OCCT instance per job. Terminating the worker frees its WASM heap
 * even after a cancelled read or a malformed file. */
self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    const occt = await start_occt({ locateFile: () => wasm_url });
    const report = (stage: string, fraction: number) => self.postMessage({ stage, fraction });
    const { meshes, root, colour_names } = read_cad(occt, new Uint8Array(data), {
      linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5,
    }, report);
    report("Indexing CAD faces and colors",0.90);
    const scene = from_step_meshes(meshes, root, colour_names);
    const transfer = Object.values(scene).filter(ArrayBuffer.isView).map(a => a.buffer as ArrayBuffer);
    self.postMessage({ scene }, { transfer });
  } catch (error) {
    const message = error instanceof Error && error.constructor === Error ? error.message : "Could not read the STEP geometry. Check the file and try again.";
    self.postMessage({ error: message });
  }
};
