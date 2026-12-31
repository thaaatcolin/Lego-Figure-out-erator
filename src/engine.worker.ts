import { generate } from "./core/generate";
import type { DesignParameters, GenerationResult, Source } from "./core/types";

export interface EngineRequest {
  source: Source;
  parameters: DesignParameters;
}

export type EngineReply =
  | { type: "progress"; stage: string; fraction: number }
  | { type: "result"; result: GenerationResult }
  | { type: "error"; message: string };

const reply = (message: EngineReply) => postMessage(message);

self.onmessage = ({ data }: MessageEvent<EngineRequest>) => {
  try {
    const result = generate(data.source, data.parameters, (stage, fraction) => reply({ type: "progress", stage, fraction }));
    reply({ type: "result", result });
  } catch (error) {
    reply({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
