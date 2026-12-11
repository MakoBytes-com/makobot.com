"use client";

/**
 * "Skip to main content". Its target wraps every page, and on the pages with
 * the top nav that wrapper starts with the nav itself, so jumping there just
 * lands a keyboard user back on the nav links. With JavaScript it goes to
 * #skip-target, which the nav places right after itself (app/components.tsx);
 * without, or on a page with no nav, it falls back to #main-content.
 */
export default function SkipLink() {
  return (
    <a
      href="#main-content"
      onClick={(e) => {
        const target = document.getElementById("skip-target") ?? document.getElementById("main-content");
        if (!target) return;
        e.preventDefault();
        target.focus();
        target.scrollIntoView({ block: "start" });
      }}
      className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-md focus:bg-[#0061aa] focus:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0061aa]"
    >
      Skip to main content
    </a>
  );
}
