# Combat SFX

The game loads local files from this folder. `prompts.json` is the reproducible
ElevenLabs authoring manifest; it is never fetched by the combat runtime and it
contains no credentials.

Generate the files with:

```powershell
$env:ELEVENLABS_API_KEY="..."
npm run sfx:generate
```

Existing files are preserved. Pass `-- --force` to replace them. When a file is
absent, `src/sfx.js` supplies a deliberately simple procedural preview so the
timing and mix can be tested before final candidates are selected.

Storm Lance is special: `storm-lance-travel.mp3` is a seamless stem. Runtime
pitch, gain, filter motion, travel duration and terminal impact weight are all
driven by the player's chosen line length and the live ability phase.
