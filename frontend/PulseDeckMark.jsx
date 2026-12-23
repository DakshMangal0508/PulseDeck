import React from 'react';

export default function PulseDeckMark({ className = 'h-5 w-5', title }) {
  const maskId = React.useId();
  return (
    <svg
      className={className}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title || undefined}
    >
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width="64" height="64" fill="#fff" />
          <path
            d="M4 32h9l4-8 5 17 5-22 5 20 4-7h10"
            stroke="#000"
            strokeWidth="4.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <rect x="6" y="14" width="34" height="36" rx="6" fill="currentColor" mask={`url(#${maskId})`} />
      <rect x="43" y="14" width="15" height="16.5" rx="4.5" fill="currentColor" fillOpacity="0.48" />
      <rect x="47.2" y="21" width="6.6" height="2.6" rx="1.3" fill="currentColor" />
      <rect x="43" y="33.5" width="15" height="16.5" rx="4.5" fill="currentColor" fillOpacity="0.48" />
      <circle cx="50.5" cy="41.75" r="2.3" fill="currentColor" />
    </svg>
  );
}
