import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(root, "public", "audio", "sfx");
const manifestPath = path.join(outputDir, "prompts.json");
const force = process.argv.includes("--force");
const apiKey = process.env.ELEVENLABS_API_KEY;

if (!apiKey) {
  console.error("ELEVENLABS_API_KEY is not set. The key must stay in this local process; never put it in src/ or public/.");
  process.exitCode = 1;
} else {
  await mkdir(outputDir, { recursive: true });
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

  for (const cue of manifest.cues) {
    const output = path.join(outputDir, cue.file);
    const exists = await stat(output).then(() => true, () => false);
    if (exists && !force) {
      console.log(`skip ${cue.id} -> ${cue.file}`);
      continue;
    }

    const response = await fetch("https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        text: cue.text,
        duration_seconds: cue.duration_seconds,
        prompt_influence: cue.prompt_influence,
        loop: cue.loop ?? false,
        model_id: manifest.model_id,
      }),
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`${cue.id}: ElevenLabs ${response.status} ${detail.slice(0, 300)}`);
    }

    await writeFile(output, Buffer.from(await response.arrayBuffer()));
    console.log(`wrote ${cue.id} -> ${cue.file}`);
  }
}
