import { BlogAutoPlayVideo } from "./video-player";

type BlogVideoProps = {
  src: string;
  poster: string;
  /** Set into the frame's top border, like the post's code panel legends. */
  title: string;
  /** Shown at the other end of the top border, such as "1:56". */
  duration?: string;
  caption?: string;
  /**
   * Play it like a moving figure: muted and looping while it's on screen, with no controls until
   * someone clicks it. For short films; leave it off for a film people sit down to watch.
   */
  autoPlay?: boolean;
  captions?: {
    src: string;
    srcLang: string;
    label: string;
  };
};

/**
 * A video in the post's figure frame: the hairline panel the figures use, with
 * corner squares and a legend in its top border. Only the poster loads until
 * someone presses play, or until an `autoPlay` film scrolls into view.
 */
export function BlogVideo({
  src,
  poster,
  title,
  duration,
  caption,
  autoPlay = false,
  captions,
}: BlogVideoProps) {
  return (
    <figure className="blog-video">
      <div className="bv-frame">
        <div className="bv-legends">
          <span className="bv-legend">{title}</span>
          {duration ? <span className="bv-legend bv-legend--end">{duration}</span> : null}
        </div>
        <span aria-hidden className="bv-corner bv-corner-tl" />
        <span aria-hidden className="bv-corner bv-corner-tr" />
        <span aria-hidden className="bv-corner bv-corner-bl" />
        <span aria-hidden className="bv-corner bv-corner-br" />
        {autoPlay ? (
          // Props cross to the browser as JSON, so an unset `captions` is left out, not undefined.
          <BlogAutoPlayVideo
            {...(captions ? { captions } : {})}
            poster={poster}
            src={src}
            title={title}
          />
        ) : (
          <video
            aria-label={title}
            className="bv-video"
            controls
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
        )}
      </div>
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}
