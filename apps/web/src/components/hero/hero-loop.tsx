'use client';

import { useEffect, useRef, useState } from 'react';
import { observeVisibility, prefersReducedMotion } from '../use-reveal';
import styles from './hero-loop.module.css';

const VIDEO_WIDTH = 1152;
const VIDEO_HEIGHT = 720;
const POSTER = '/hero/app-loop-poster.webp';

/**
 * A silent screen recording of the live apps: a deal marked Won in CRM, the Projects recipe that
 * starts a project from it, and the new project showing the CRM account. Plays only while on screen,
 * stays on its poster under reduced motion until the visitor presses play, and can always be paused.
 */
export function HeroLoop() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isUserPaused, setIsUserPaused] = useState(false);
  const [hasUserStarted, setHasUserStarted] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (isUserPaused) {
      video.pause();
      return;
    }
    if (prefersReducedMotion() && !hasUserStarted) return;
    return observeVisibility(video, (isVisible) => {
      if (!isVisible) {
        video.pause();
        return;
      }
      // A blocked autoplay leaves the poster up and the button on "Play", which is the right fallback.
      video.play().catch(() => setIsPlaying(false));
    });
  }, [isUserPaused, hasUserStarted]);

  function toggle() {
    if (isPlaying) {
      setIsUserPaused(true);
      return;
    }
    setHasUserStarted(true);
    setIsUserPaused(false);
  }

  return (
    <figure className={styles.visual} data-testid="hero-video">
      <div className={styles.frame}>
        <video
          ref={videoRef}
          className={styles.video}
          width={VIDEO_WIDTH}
          height={VIDEO_HEIGHT}
          poster={POSTER}
          preload="none"
          muted
          loop
          playsInline
          disablePictureInPicture
          aria-label="Screen recording: a deal is marked Won in KitStak CRM, a project starts in KitStak Projects, and the project shows the CRM account."
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
        >
          <source src="/hero/app-loop.mp4" type="video/mp4" />
        </video>
      </div>
      <figcaption className={styles.caption}>
        <span>A deal marked Won in CRM starts its project in Projects. Recorded in the live apps.</span>
        <button
          type="button"
          className={styles.toggle}
          onClick={toggle}
          aria-label={isPlaying ? 'Pause the screen recording' : 'Play the screen recording'}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            {isPlaying ? (
              <path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor" />
            ) : (
              <path d="M5 3l8 5-8 5z" fill="currentColor" />
            )}
          </svg>
        </button>
      </figcaption>
    </figure>
  );
}
