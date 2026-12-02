/** Original corner wash for the home hero: layered fluid ribbons, not a picture. */
export function HeroWave() {
  return (
    <svg viewBox="0 0 640 480" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ksWaveDeep" x1="640" y1="0" x2="160" y2="420" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#071833" stopOpacity="0.55" />
          <stop offset="0.42" stopColor="#1F5FBF" stopOpacity="0.28" />
          <stop offset="1" stopColor="#1F5FBF" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="ksWaveMid" x1="660" y1="20" x2="220" y2="410" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#1F5FBF" stopOpacity="0.62" />
          <stop offset="0.5" stopColor="#5B93E0" stopOpacity="0.32" />
          <stop offset="1" stopColor="#D6E7FB" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="ksWaveSky" x1="640" y1="0" x2="280" y2="360" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8EBCF2" stopOpacity="0.7" />
          <stop offset="0.55" stopColor="#C5DCF8" stopOpacity="0.28" />
          <stop offset="1" stopColor="#EAF3FC" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="ksWaveFoam" x1="620" y1="40" x2="300" y2="280" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#F4F8FD" stopOpacity="0.85" />
          <stop offset="1" stopColor="#F4F8FD" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="ksWaveRed" x1="640" y1="0" x2="300" y2="318" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#C8102E" stopOpacity="0.7" />
          <stop offset="0.55" stopColor="#C8102E" stopOpacity="0.28" />
          <stop offset="1" stopColor="#C8102E" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M660-40c-90 36-70 130-170 168-110 42-70 140 40 176 130 42 90 130 190 168V-40H660Z"
        fill="url(#ksWaveDeep)"
      />
      <path
        d="M680 8C560 48 590 150 470 196c-108 42-62 128 48 162 128 40 86 112 182 140V8H680Z"
        fill="url(#ksWaveMid)"
      />
      <path
        d="M700-20C590 24 630 120 520 168c-96 42-48 118 62 150 96 28 70 96 148 118"
        stroke="url(#ksWaveSky)"
        strokeWidth="46"
        strokeLinecap="round"
      />
      <path
        d="M690 36C580 78 610 156 510 198c-84 36-40 100 56 126"
        stroke="url(#ksWaveFoam)"
        strokeWidth="16"
        strokeLinecap="round"
      />
      <path
        d="M676 18C574 62 608 146 508 190c-78 34-36 92 52 116"
        stroke="url(#ksWaveRed)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M704 92c-86 28-64 96-150 124"
        stroke="url(#ksWaveRed)"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}
