/** The landscape is static SVG. Mini renders it once with the home page. */
export function Landscape() {
  return (
    <svg
      className="landscape"
      viewBox="0 0 256 128"
      fill="currentColor"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <defs>
        <pattern id="grain" width="3" height="3" patternUnits="userSpaceOnUse">
          <path d="M0 0h1v1H0z" />
        </pattern>
        <pattern id="tile" width="5" height="3" patternUnits="userSpaceOnUse">
          <path d="M0 0h4v1H0zM2 1h1v2H2z" fill="#555" />
        </pattern>
        <pattern id="crop" width="4" height="4" patternUnits="userSpaceOnUse">
          <path d="M0 0h1v1H0zM2 2h1v1H2z" />
        </pattern>
        <path
          id="pine"
          d="M0 0h-1v-3h-5v-2h2v-3h-1v-1h2v-3h-1v-1h2v-3h1v-3h2v3h1v3h2v1H3v3h2v1H4v3h2v2H1v3z"
        />
        <path id="star" d="M0 -2h1v2h2v1H1v2H0V1h-2V0h2z" />
        <g id="sail">
          <path d="M-1 0v-37h2V0zm-7-37h7v1h-6v24h6v1h-7z" />
          <path d="M-8-32h8m-8 5h8m-8 5h8m-8 5h8" stroke="currentColor" />
        </g>
      </defs>

      <g fill="#999">
        <use href="#star" x="44" y="42" />
        <use href="#star" x="119" y="26" />
        <use href="#star" x="216" y="37" />
        <use href="#star" x="232" y="59" />
        <path d="M66 27h1v1h-1zM100 14h1v1h-1zM126 51h1v1h-1zM203 16h1v1h-1zM25 60h1v1h-1z" />
      </g>
      <path d="M67 64V53h2v-5h3v-4h4v-3h5v-2h12v2h5v3h4v4h3v5h2v11z" />
      <path d="M55 54h41m-15 4h34m-54 3h56" stroke="black" strokeWidth="2" />
      <path
        d="M20 85l28-16 11 3 15-8 22 7 24-14 24 13 24-5 20 5 28-13 30 18 10 1v31H20z"
        fill="url(#grain)"
      />
      <path d="M7 92l48-14 35 5 33-11 31 5 41-8 61 17v42H7z" fill="#141414" />
      <path d="M22 90l33-12 35 5 33-11 31 5 41-8 61 17" fill="none" stroke="#666" />
      <g fill="#666">
        {[36, 48, 55, 70, 76, 90, 123, 131, 139, 188, 196, 213, 228].map((x, i) => (
          <use
            href="#pine"
            key={x}
            transform={`translate(${x} ${86 - (i % 5)}) scale(${0.45 + (i % 4) / 7})`}
          />
        ))}
      </g>

      <g transform="translate(159 45)">
        <path d="M-14 40l5-35h18l6 35z" fill="#111" stroke="#ddd" />
        <path d="M-13 39l5-33H2l-1 33zM-12 4V2h2v-3h3v-3h3v-2h8v2h3v3h3v3h2v2z" />
        <path d="M-11 9h22m-21 19h22m-23-4h24" stroke="#bcbcbc" />
        <path d="M-6 13h4v6h-4zM-7 32h5v9h-5z" fill="black" />
        {[30, 120, 210, 300].map((angle) => (
          <use href="#sail" key={angle} transform={`rotate(${angle})`} />
        ))}
        <circle r="3" fill="black" stroke="currentColor" />
        <circle r="1" />
      </g>
      <g transform="translate(95 67)">
        <path d="M0 20V9l9-9h24l8 10v10z" fill="black" stroke="#ddd" />
        <path d="M9 0h24l9 10H18z" fill="url(#tile)" />
        <path
          d="M0 20V9l9-9 9 10v10zM7 5h4v4H7zM4 12h10v8h-10z"
          fill="currentColor"
          fillRule="evenodd"
        />
        <path d="M4 12l10 8m-10 0l10-8M22 13h3v3h-3zM32 13h3v3h-3z" stroke="#eee" />
      </g>

      <path d="M0 93l77-8 77-2 45-7 57 15v37H0z" fill="#000" />
      <path d="M0 93l77-8 77-2 45-7 57 15M50 91l104-8 73 16" stroke="#999" fill="none" />
      <path
        d="M46 128l89-42-69 42zm48 0 46-42-34 42zm48 0 3-42 10 42zm47 0-38-42 55 42zm43 0-75-42 97 42z"
        fill="url(#crop)"
      />
      <path
        d="M6 118l121-31-67 21zm59 10 73-42-49 32zm49 0 28-42-18 38zm47 0-13-42 23 42zm47 0-54-42 69 42zm48-13-93-29 93 22z"
        fill="#aaa"
      />
      <g fill="#bbb">
        <use href="#pine" transform="translate(62 95) scale(1.4)" />
        <use href="#pine" transform="translate(76 96) scale(.9)" />
        <use href="#pine" transform="translate(209 88) scale(1.75)" />
        <use href="#pine" transform="translate(225 91) scale(1.2)" />
      </g>
      <path d="M0 101l69-7 24 1-93 25zm175-16 38-1 43 6v19z" fill="#000" />
      <path
        d="M12 105l70-11m-70 15 70-12M23 98v16m15-17v13m14-16v12m13-14v10m12-11v9M186 88l70 14m-70-11 70 16m-61-22v11m12-9v12m13-10v14m15-12v15m16-12v16"
        stroke="#999"
      />
    </svg>
  );
}
