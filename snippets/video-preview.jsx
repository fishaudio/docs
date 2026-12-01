import { useEffect, useRef, useState } from "react";

export const VideoPreview = ({
  src,
  poster,
  title = "Watch the demo",
  caption,
  details,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const videoRef = useRef(null);
  const playerRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const updateTime = () => setCurrentTime(video.currentTime);
    const updateDuration = () => {
      if (Number.isFinite(video.duration)) {
        setDuration(video.duration);
      }
    };
    const handlePlay = () => {
      setIsPlaying(true);
      setHasStarted(true);
    };
    const handlePause = () => setIsPlaying(false);
    const handleFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === playerRef.current);
    };

    if (video.readyState >= 1) {
      updateDuration();
    }

    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("loadedmetadata", updateDuration);
    video.addEventListener("durationchange", updateDuration);
    video.addEventListener("play", handlePlay);
    video.addEventListener("pause", handlePause);
    video.addEventListener("ended", handlePause);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      video.removeEventListener("timeupdate", updateTime);
      video.removeEventListener("loadedmetadata", updateDuration);
      video.removeEventListener("durationchange", updateDuration);
      video.removeEventListener("play", handlePlay);
      video.removeEventListener("pause", handlePause);
      video.removeEventListener("ended", handlePause);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      document.querySelectorAll("audio, video").forEach(other => {
        if (other !== video) other.pause();
      });
      video.play().catch(() => setIsPlaying(false));
    } else {
      video.pause();
    }
  };

  const handleProgressChange = e => {
    const video = videoRef.current;
    if (!video) return;
    const newTime = parseFloat(e.target.value);
    video.currentTime = newTime;
    setCurrentTime(newTime);
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else if (playerRef.current?.requestFullscreen) {
      playerRef.current.requestFullscreen().catch(() => {});
    } else {
      videoRef.current?.webkitEnterFullscreen?.();
    }
  };

  const formatTime = time => {
    if (!Number.isFinite(time)) return "0:00";
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };

  return (
    <div
      ref={playerRef}
      className={
        isFullscreen
          ? "flex flex-col h-full w-full bg-black overflow-hidden not-prose"
          : "border rounded-lg bg-card border-gray-200 dark:border-gray-800 overflow-hidden not-prose"
      }
    >
      {!isFullscreen && (
        <div className="flex justify-between sm:grid sm:grid-cols-3 items-center gap-2 px-3 py-1.5 bg-muted border-b border-gray-200 dark:border-gray-800">
          <span className="text-xs font-medium">{title}</span>
          <span className="text-xs font-semibold text-muted-foreground text-right sm:text-center">
            {caption}
          </span>
          <span className="hidden sm:block text-xs text-muted-foreground justify-self-end">
            {details}
          </span>
        </div>
      )}

      <div
        className={
          isFullscreen
            ? "relative flex flex-1 min-h-0 items-center justify-center bg-black"
            : "relative bg-black"
        }
      >
        <video
          ref={videoRef}
          src={src}
          poster={poster}
          preload="metadata"
          playsInline
          onClick={togglePlay}
          className={
            isFullscreen
              ? "block max-h-full max-w-full object-contain m-0 cursor-pointer"
              : "block w-full h-auto m-0 cursor-pointer"
          }
        />
        {!hasStarted && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Play video"
            className="absolute inset-0 flex items-center justify-center bg-black/10 hover:bg-black/20 transition-colors cursor-pointer"
          >
            <span className="w-14 h-14 flex items-center justify-center rounded-full bg-white/90 text-gray-900 shadow-lg">
              <svg
                className="w-6 h-6 ml-1"
                fill="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
          </button>
        )}
      </div>

      <div
        className={
          isFullscreen
            ? "flex-shrink-0 px-3 py-1.5 bg-black/90 border-t border-white/15"
            : "px-3 py-1.5 bg-card border-t border-gray-200 dark:border-gray-800"
        }
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="flex-shrink-0 w-6 h-6 flex items-center justify-center bg-gray-300 dark:bg-gray-600 text-gray-800 dark:text-gray-200 rounded-full hover:opacity-80 transition-opacity cursor-pointer"
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <svg
                className="w-3 h-3"
                fill="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z" />
              </svg>
            ) : (
              <svg
                className="w-3 h-3 ml-0.5"
                fill="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>

          <div className="flex-1 flex items-center gap-2">
            <span className="text-xs font-mono tabular-nums text-gray-500 dark:text-gray-400 min-w-[35px]">
              {formatTime(currentTime)}
            </span>
            <div
              className={`flex-1 relative rounded-full focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 ${
                isFullscreen
                  ? "focus-within:outline-gray-300"
                  : "focus-within:outline-gray-600 dark:focus-within:outline-gray-300"
              }`}
            >
              <div className="relative h-1 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                <div
                  className="absolute top-0 left-0 h-full bg-gray-400 dark:bg-gray-500 transition-all duration-100"
                  style={{
                    width: `${duration ? (currentTime / duration) * 100 : 0}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min="0"
                max={duration || 0}
                step="0.01"
                value={currentTime}
                onChange={handleProgressChange}
                aria-label="Seek"
                className="absolute left-0 top-1/2 -translate-y-1/2 w-full h-5 opacity-0 cursor-pointer"
              />
            </div>
            <span className="text-xs font-mono tabular-nums text-gray-500 dark:text-gray-400 min-w-[35px]">
              {formatTime(duration)}
            </span>
          </div>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="flex-shrink-0 w-6 h-6 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:opacity-80 cursor-pointer"
            aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
          >
            {isFullscreen ? (
              <svg
                className="w-3.5 h-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"
                />
              </svg>
            ) : (
              <svg
                className="w-3.5 h-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"
                />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
