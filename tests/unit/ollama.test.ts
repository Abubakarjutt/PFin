import { describe, it, expect } from "vitest";
import {
  buildLayout,
  isModelPulled,
  isSetupComplete,
  ollamaModelName,
  ollamaPort,
  ollamaServerUrl,
} from "../../desktop/embedded/ollama";

const env = (o: Record<string, string> = {}) => o as unknown as NodeJS.ProcessEnv;

describe("ollama engine helpers", () => {
  it("defaults to Ollama's own port and the Gemma model", () => {
    expect(ollamaPort(env({}))).toBe(11434);
    expect(ollamaPort(env({ OLLAMA_PORT: "12000" }))).toBe(12000);
    expect(ollamaPort(env({ OLLAMA_PORT: "junk" }))).toBe(11434);
    expect(ollamaModelName(env({}))).toBe("gemma4:e4b");
    expect(ollamaModelName(env({ OLLAMA_MODEL: "gemma2b" }))).toBe("gemma4:e4b");
    expect(ollamaModelName(env({ OLLAMA_MODEL: "qwen3:8b" }))).toBe("qwen3:8b");
    expect(ollamaServerUrl("127.0.0.1", 11434)).toBe("http://127.0.0.1:11434");
  });

  it("keeps the engine under the user data folder", () => {
    const l = buildLayout(env({}), "/data", "darwin");
    expect(l.bin).toBe("/data/ollama/bin/ollama");
    expect(l.modelsDir).toBe("/data/ollama/models");
    expect(buildLayout(env({ TRIVIO_OLLAMA_HOME: "/x" }), "/data", "win32").bin).toBe("/x/bin/ollama.exe");
  });

  it("recognises a pulled model by name or tag", () => {
    expect(isModelPulled(["gemma4:e4b"], "gemma4:e4b")).toBe(true);
    expect(isModelPulled(["gemma4:e4b-q4_0"], "gemma4:e4b")).toBe(true);
    expect(isModelPulled(["llama3:latest"], "llama3")).toBe(true);
    expect(isModelPulled([], "gemma4:e4b")).toBe(false);
    expect(isModelPulled(["qwen3:8b"], "gemma4:e4b")).toBe(false);
  });

  it("is ready only when installed, running and the model is there", () => {
    expect(isSetupComplete({ binaryInstalled: true, serverRunning: true, modelAvailable: true })).toBe(true);
    expect(isSetupComplete({ binaryInstalled: true, serverRunning: true, modelAvailable: false })).toBe(false);
    expect(isSetupComplete({ binaryInstalled: false, serverRunning: true, modelAvailable: true })).toBe(false);
  });
});
