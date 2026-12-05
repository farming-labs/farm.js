import type { ReactNode } from "react";
import { useArtworkMotion } from "../use-artwork-motion";

const FARM_MARK = (
  <svg viewBox="125 68 161 152" aria-hidden="true">
    <path
      d="M157 68H133C128.582 68 125 71.5817 125 76V100C125 104.418 128.582 108 133 108H157C161.418 108 165 104.418 165 100V76C165 71.5817 161.418 68 157 68Z"
      fill="#F5F5F4"
    />
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M182.383 68H280.617C282.045 68 283.414 68.8429 284.423 70.3431C285.433 71.8434 286 73.8783 286 76V100C286 102.122 285.433 104.157 284.423 105.657C283.414 107.157 282.045 108 280.617 108H182.383C180.955 108 179.586 107.157 178.577 105.657C177.567 104.157 177 102.122 177 100V76C177 73.8783 177.567 71.8434 178.577 70.3431C179.586 68.8429 180.955 68 182.383 68ZM271.852 81C270.747 81 269.852 81.8954 269.852 83V93C269.852 94.1046 270.747 95 271.852 95H277.272C278.376 95 279.272 94.1046 279.272 93V83C279.272 81.8954 278.376 81 277.272 81H271.852Z"
      fill="#F5F5F4"
    />
    <path
      d="M157 124H133C128.582 124 125 127.582 125 132V156C125 160.418 128.582 164 133 164H157C161.418 164 165 160.418 165 156V132C165 127.582 161.418 124 157 124Z"
      fill="#A3A3A3"
    />
    <path
      d="M280.334 124H182.666C179.537 124 177 127.582 177 132V156C177 160.418 179.537 164 182.666 164H280.334C283.463 164 286 160.418 286 156V132C286 127.582 283.463 124 280.334 124Z"
      fill="#A3A3A3"
    />
    <path
      d="M157 180H133C128.582 180 125 183.582 125 188V212C125 216.418 128.582 220 133 220H157C161.418 220 165 216.418 165 212V188C165 183.582 161.418 180 157 180Z"
      fill="#595959"
    />
    <path
      d="M230.189 180H182.811C179.602 180 177 183.582 177 188V212C177 216.418 179.602 220 182.811 220H230.189C233.398 220 236 216.418 236 212V188C236 183.582 233.398 180 230.189 180Z"
      fill="#595959"
    />
  </svg>
);

/** The partner in an integration banner: its name as the cell tag spells it, and its mark. */
export interface Integration {
  name: string;
  mark: ReactNode;
}

export const INTEGRATIONS = {
  openship: {
    name: "OPENSHIP",
    // OpenShip's mark is a plain ring.
    mark: (
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="45" fill="none" stroke="#F5F5F4" strokeWidth="9" />
      </svg>
    ),
  },
} satisfies Record<string, Integration>;

// Rails run along every cell edge and out of the frame; a crosshair marks each place they meet.
const RAIL_X = ["0", "var(--cell)", "calc(var(--cell) + var(--gap))", "100%"];
const RAIL_Y = ["0", "100%"];

// The × between the marks is woven from threads strung across the gap, each from a point on one
// cell's edge to the mirrored point on the other's, so they all cross at the junction. The gap is
// 14 units wide and the cells 28 tall, matching --gap and --cell in blog.css.
const THREADS = Array.from({ length: 15 }, (_, index) => (28 * index) / 14);

/** The woven threads. The lit copy sits on top, and blog.css slides a band of light across it. */
function Weave({ lit = false }: { lit?: boolean }) {
  return (
    <svg
      className={`blog-integration-weave${lit ? " blog-integration-weave--lit" : ""}`}
      viewBox="0 0 14 28"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {THREADS.map((y) => (
        <line key={y} x1="0" y1={y} x2="14" y2={28 - y} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

/** The real pipeline OpenShip runs for a Farm.js app, written under the lockup. */
const PIPELINE = ["farm.config.ts", "farm build", ".farm/.output"];

/**
 * A co-branded banner for an integration, after Vercel's partner cards: the two marks in
 * lit grid cells, a × woven from threads between them, the pipeline underneath, and one loop of
 * motion: a beam runs the bottom rail, a band of light flows through the threads from one mark to
 * the other and lights the knot as it passes, and the partner's mark pings when the light arrives.
 */
export function IntegrationArtwork({
  integration,
  fullBleed = false,
}: {
  integration: Integration;
  fullBleed?: boolean;
}) {
  const [ref, motion] = useArtworkMotion<HTMLDivElement>();
  return (
    <div
      ref={ref}
      className={`blog-integration-art${fullBleed ? " blog-integration-art--full-bleed" : ""}`}
      data-motion={motion}
      aria-hidden="true"
    >
      {!fullBleed && (
        <>
          <div className="blog-art-corner blog-art-corner--tl" />
          <div className="blog-art-corner blog-art-corner--tr" />
          <div className="blog-art-corner blog-art-corner--bl" />
          <div className="blog-art-corner blog-art-corner--br" />
        </>
      )}
      <div className="blog-integration-glow" />
      <div className="blog-integration-cells">
        {RAIL_X.map((left) => (
          <span key={left} className="blog-integration-rail" style={{ left }} />
        ))}
        {RAIL_Y.map((top) => (
          <span
            key={top}
            className="blog-integration-rail blog-integration-rail--h"
            style={{ top }}
          />
        ))}
        <span className="blog-integration-beam" />
        {RAIL_X.flatMap((left) =>
          RAIL_Y.map((top) => (
            <span key={`${left} ${top}`} className="blog-integration-cross" style={{ left, top }} />
          )),
        )}
        <Weave />
        <Weave lit />
        <div className="blog-integration-cell">
          {FARM_MARK}
          <span className="blog-integration-tag">
            01 <span>FARM.JS</span>
          </span>
        </div>
        <span className="blog-integration-junction" />
        <div className="blog-integration-cell blog-integration-cell--partner">
          <span className="blog-integration-ping" />
          <span className="blog-integration-ping" />
          {integration.mark}
          <span className="blog-integration-tag">
            02 <span>{integration.name}</span>
          </span>
        </div>
        <div className="blog-integration-pipeline">
          {PIPELINE.map((step, index) => (
            <span key={step}>
              {index > 0 && <span className="blog-integration-arrow">→</span>}
              {step}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
