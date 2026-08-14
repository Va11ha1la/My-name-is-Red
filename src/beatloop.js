import { MikuTapAudio } from "./mikutap-audio.js";

/**
 * Game-facing name retained for the existing main loop.
 *
 * The implementation is now the original MikuTap two-track scheduler plus
 * its 32 quantized vocal pads.  Keeping this thin compatibility class means
 * the Conductor, loading screen, level transitions, and debug probes keep the
 * same API while the actual sound system returns to MikuTap's data and timing.
 */
export class BeatLoopBgm extends MikuTapAudio {
  constructor(sfx, options = {}) {
    super(sfx, options);
    this.bedWanted = 1;
  }

  /** Transition hook used by LevelTransition. The grid never stops. */
  setBedDuck(on, fade = 0.55) {
    this.bedWanted = on ? 0 : 1;
    this.setMusicDuck(on, fade);
  }
}
