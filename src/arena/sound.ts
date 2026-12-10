import { Howl } from "howler";

export type SoundCue = "start" | "shot" | "shield" | "elimination" | "alliance" | "winner";

const settings = {
  start: [0.6, 90, 320],
  shot: [0.18, 540, 80],
  shield: [0.4, 220, 620],
  elimination: [0.65, 155, 28],
  alliance: [0.35, 330, 525],
  winner: [1.6, 130, 260],
} as const;

function createCue(cue: SoundCue) {
  const [duration, first, last] = settings[cue];
  const rate = 22050;
  const count = Math.ceil(rate * duration);
  const data = new Uint8Array(44 + count * 2);
  const view = new DataView(data.buffer);
  const write = (offset: number, value: string) => {
    for (const [index, letter] of [...value].entries()) data[offset + index] = letter.charCodeAt(0);
  };

  write(0, "RIFF");
  view.setUint32(4, data.length - 8, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, count * 2, true);

  let phase = 0;
  for (let index = 0; index < count; index++) {
    const t = index / count;
    const frequency = cue === "winner"
      ? first * [1, 1.25, 1.5, 2][Math.min(3, Math.floor(t * 5))]
      : first + (last - first) * t;
    phase += 2 * Math.PI * frequency / rate;
    const envelope = Math.min(1, index / 180) * (1 - t) ** 2;
    const harmonics = Math.sin(phase) * 0.72 + Math.sin(phase * 2.01) * 0.2;
    const grit = cue === "elimination" ? 0.35 * Math.sin(index ** 1.13) : 0;
    view.setInt16(44 + index * 2, (harmonics + grit) * envelope * 22000, true);
  }

  let bytes = "";
  for (let index = 0; index < data.length; index += 8192) {
    bytes += String.fromCharCode(...data.subarray(index, index + 8192));
  }
  return new Howl({ src: ["data:audio/wav;base64," + btoa(bytes)], format: ["wav"], volume: 0.48 });
}

export function createArenaAudio() {
  const cues = new Map<SoundCue, Howl>();
  return {
    play(cue: SoundCue) {
      const sound = cues.get(cue) ?? createCue(cue);
      cues.set(cue, sound);
      sound.stop();
      sound.play();
    },
    dispose() {
      for (const sound of cues.values()) sound.unload();
      cues.clear();
    },
  };
}
