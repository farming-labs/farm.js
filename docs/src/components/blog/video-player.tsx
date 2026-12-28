"use client";

import { useEffect, useRef, useState } from "react";

type BlogAutoPlayVideoProps = {
  src: string;
  poster: string;
  title: string;
  captions?: {
    src: string;
    srcLang: string;
    label: string;
  };
};

/** How much of the film has to be on screen before it plays. */
const VISIBLE_RATIO = 0.5;

/** The events that count as a visitor's go-ahead for sound in every browser. */
const ACTIVATION_EVENTS = ["pointerdown", "keydown", "touchend"] as const;

/**
 * A short film that reads like a moving figure: it plays with sound while it's on screen, pauses
 * off it, and shows no controls until someone clicks it. Browsers refuse sound until the visitor
 * has clicked, tapped or typed on the page, so until then it plays muted, says so, and turns the
 * sound on at that first interaction. Under reduced motion it holds its poster until clicked.
 */
export function BlogAutoPlayVideo({ src, poster, title, captions }: BlogAutoPlayVideoProps) {
  const video = useRef<HTMLVideoElement>(null);
  // The click target is hidden until hydrated: before then a click could not start anything.
  const [ready, setReady] = useState(false);
  const [watching, setWatching] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);

  useEffect(() => setReady(true), []);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    // The controls are rendered now, so the film can take focus from the click target that just
    // went away.
    if (watching) element.focus();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.intersectionRatio < VISIBLE_RATIO) {
          element.pause();
          return;
        }
        if (watching || reducedMotion.matches) return;
        element.play().catch((error: unknown) => {
          // An AbortError only means a pause() interrupted this play().
          if (!(error instanceof DOMException) || error.name !== "NotAllowedError") return;
          // Even muted playback was refused (Low Power Mode, a browser setting): keep the poster
          // and the click target, which still play the film.
          if (element.muted) return;
          element.muted = true;
          setSoundBlocked(true);
          element.play().catch(() => {});
        });
      },
      { threshold: VISIBLE_RATIO },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [watching]);

  useEffect(() => {
    const element = video.current;
    if (!soundBlocked || !element) return;
    const unmute = () => {
      element.muted = false;
      setSoundBlocked(false);
    };
    for (const type of ACTIVATION_EVENTS) window.addEventListener(type, unmute, { once: true });
    return () => {
      for (const type of ACTIVATION_EVENTS) window.removeEventListener(type, unmute);
    };
  }, [soundBlocked]);

  function watch() {
    const element = video.current;
    if (!element) return;
    setWatching(true);
    setSoundBlocked(false);
    element.muted = false;
    // The controls show on the next render, so a failed play is visible there.
    element.play().catch(() => {});
  }

  return (
    <>
      <video
        ref={video}
        aria-label={title}
        className="bv-video"
        controls={watching}
        playsInline
        poster={poster}
        preload="none"
        src={src}
      >
        {captions ? (
          <track
            default
            kind="captions"
            label={captions.label}
            src={captions.src}
            srcLang={captions.srcLang}
          />
        ) : null}
        <a href={src}>Download the video</a>
      </video>
      {ready && !watching ? (
        <button
          aria-label={
            soundBlocked ? `Turn on the sound for ${title}` : `Show the controls for ${title}`
          }
          className="bv-watch"
          data-sound-blocked={soundBlocked ? "" : undefined}
          onClick={watch}
          type="button"
        >
          <span aria-hidden className="bv-watch-label">
            {soundBlocked ? "Tap for sound" : "Show controls"}
          </span>
        </button>
      ) : null}
    </>
  );
}
