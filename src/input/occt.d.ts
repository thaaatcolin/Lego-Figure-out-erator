declare module "occt-import-js" {
  interface StepResult {
    success: boolean;
    root: { name: string; meshes: number[]; children: StepResult["root"][] };
    meshes: {
      name?: string;
      color?: [number, number, number];
      attributes: { position: { array: number[] } };
      index: { array: number[] };
      brep_faces?: { first: number; last: number; color: [number, number, number] | null }[];
    }[];
  }
  interface Occt {
    ReadStepFile(content: Uint8Array, options: Record<string, unknown> | null): StepResult;
  }
  export default function start_occt(options?: { locateFile?: (path: string) => string }): Promise<Occt>;
}
