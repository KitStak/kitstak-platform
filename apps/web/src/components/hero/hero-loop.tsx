'use client';

import { useEffect, useRef } from 'react';
import { observeVisibility, prefersReducedMotion } from '../use-reveal';
import styles from './hero-loop.module.css';

const VIDEO_WIDTH = 1152;
const VIDEO_HEIGHT = 720;
const POSTER = '/hero/app-loop-poster.webp';

/**
 * A silent screen recording of the live apps: a deal marked Won in CRM, the Projects recipe that
 * starts a project from it, and the new project showing the CRM account. Plays only while on screen
 * and stays on its poster under reduced motion.
 */
export function HeroLoop() {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || prefersReducedMotion()) return;
    return observeVisibility(video, (isVisible) => {
      if (!isVisible) {
        video.pause();
        return;
      }
      // A blocked autoplay leaves the poster up, which is the right fallback.
      video.play().catch(() => {});
    });
  }, []);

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
        >
          <source src="/hero/app-loop.mp4" type="video/mp4" />
        </video>
      </div>
      <figcaption className={styles.caption}>
        A deal marked Won in CRM starts its project in Projects. Recorded in the live apps.
      </figcaption>
    </figure>
  );
}
