import { Volume1, Volume2, VolumeX } from "lucide-react";
import { useAudioStore } from "@/audio/sound";

/**
 * Persistent header mute + volume control. Preferences live in sessionStorage
 * (see audio/sound.ts), so they survive reloads in the same browser session.
 */
export default function SoundControl() {
  const muted = useAudioStore((s) => s.muted);
  const volume = useAudioStore((s) => s.volume);
  const unlocked = useAudioStore((s) => s.unlocked);
  const toggleMuted = useAudioStore((s) => s.toggleMuted);
  const setVolume = useAudioStore((s) => s.setVolume);
  const Icon = muted || volume === 0 ? VolumeX : volume < 0.45 ? Volume1 : Volume2;

  return (
    <div
      className={`sound-control${muted ? " sound-control--muted" : ""}`}
      data-testid="sound-control"
      data-audio-state={unlocked ? "running" : "locked"}
      data-audio-unlocked={unlocked ? "true" : "false"}
    >
      <button
        type="button"
        className="sound-control__toggle"
        data-testid="sound-toggle-btn"
        aria-label={muted ? "Unmute sound" : "Mute sound"}
        aria-pressed={muted}
        title={muted ? "Sound muted" : `Sound on · ${Math.round(volume * 100)}%`}
        onClick={toggleMuted}
      >
        <Icon size={15} />
      </button>
      <input
        type="range"
        className="sound-control__slider"
        data-testid="sound-volume-slider"
        min={0}
        max={1}
        step={0.05}
        value={volume}
        aria-label="Sound volume"
        onChange={(e) => setVolume(Number(e.target.value))}
      />
    </div>
  );
}
