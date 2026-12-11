"use client";

import { useEffect, useState } from "react";

/* The looping hero video and its Pause / Play button (WCAG 2.2.2: anything
   that moves for more than five seconds needs a way to stop it).

   The video does not autoplay from the markup. It starts from here, and only
   when the visitor has not asked their system for reduced motion; with
   reduced motion on it never plays (CSS hides it as well) and the still poster
   underneath is the whole hero. A pause is remembered for the session. */

const VIDEO_ID = "hero-video";
const PAUSED_KEY = "makobot-hero-paused";

export function HeroVideo({ src, poster }: { src: string; poster: string }) {
  return (
    <video
      id={VIDEO_ID}
      className="hero-full-video"
      src={src}
      poster={poster}
      loop
      muted
      playsInline
      preload="none"
      aria-hidden="true"
      tabIndex={-1}
    />
  );
}

export function HeroVideoToggle() {
  const [paused, setPaused] = useState(true);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const video = document.getElementById(VIDEO_ID) as HTMLVideoElement | null;
    if (!video) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");

    const apply = () => {
      let userPaused = false;
      try {
        userPaused = sessionStorage.getItem(PAUSED_KEY) === "1";
      } catch {
        /* storage blocked: treat as not paused */
      }
      setReduced(mq.matches);
      if (mq.matches || userPaused) {
        video.pause();
        setPaused(true);
        return;
      }
      video.preload = "auto";
      video.play().then(
        () => setPaused(false),
        () => setPaused(true) // autoplay refused (data saver, policy): the still stays
      );
    };

    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  if (reduced) return null;

  const toggle = () => {
    const video = document.getElementById(VIDEO_ID) as HTMLVideoElement | null;
    if (!video) return;
    if (video.paused) {
      try {
        sessionStorage.removeItem(PAUSED_KEY);
      } catch {
        /* ignore */
      }
      video.preload = "auto";
      video.play().then(
        () => setPaused(false),
        () => setPaused(true)
      );
    } else {
      video.pause();
      setPaused(true);
      try {
        sessionStorage.setItem(PAUSED_KEY, "1");
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={paused ? "Play the background video" : "Pause the background video"}
      className="hero-video-toggle inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/90 hover:bg-white text-[#1d3554] text-xs font-semibold shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0061aa]"
    >
      <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="currentColor" aria-hidden="true">
        {paused ? <path d="M8 5v14l11-7z" /> : <path d="M6 5h4v14H6zM14 5h4v14h-4z" />}
      </svg>
      {paused ? "Play" : "Pause"}
    </button>
  );
}
