import type { Metadata } from "@farm.js/core";
import { ArrowRight, Newspaper } from "lucide-react";
import { BlogAuthor } from "../../components/blog/author";
import { BlogExplore } from "../../components/blog/explore";
import { BlogPostIndex } from "../../components/blog/post-index";
import { POST_ART } from "../../components/blog/post-art";
import { IndexedLabel } from "../../components/site-chrome";
import { posts } from "../../lib/blog";

export const dynamic = "force-static";

export const metadata = {
  openGraph: { title: "Blog — Farm.js", url: "/blog" },
  title: "Blog — Farm.js",
  description: "Releases, engineering notes, and ideas from the people building Farm.js.",
} satisfies Metadata;

export default function BlogPage() {
  const list = posts.map(({ post }) => post);
  const [featured] = list;

  return (
    <>
      <header className="blog-index-header">
        <div>
          <div className="blog-eyebrow">
            <IndexedLabel index="05" label="From the framework" />
          </div>
          <h1>
            The Farm.js blog<span className="blog-title-period">.</span>
          </h1>
          <p className="blog-index-description">Releases, engineering notes, and ideas.</p>
        </div>
      </header>

      <section className="blog-featured-section" aria-labelledby="latest-title">
        <BlogPostIndex
          heading={
            <h2 id="latest-title">
              <IndexedLabel index="05.1" icon={Newspaper} label="Latest posts" />
            </h2>
          }
          posts={list}
          featuredHref={featured.href}
          featured={
            <article className="blog-featured" aria-labelledby="featured-title">
              <div className="blog-featured-copy">
                <div className="blog-post-meta">
                  <span className="blog-category" data-category={featured.category}>
                    {featured.category}
                  </span>
                  <time dateTime={featured.dateTime}>{featured.date}</time>
                </div>
                <h3 id="featured-title">
                  <a href={featured.href}>{POST_ART[featured.href].heading}</a>
                </h3>
                <p>{featured.description}</p>
              </div>
              {POST_ART[featured.href].card}
              <div className="blog-featured-bottom">
                <BlogAuthor post={featured} />
                <a className="blog-read-link" href={featured.href}>
                  Read article <ArrowRight aria-hidden size={16} strokeWidth={1.5} />
                </a>
              </div>
            </article>
          }
        />
      </section>

      <BlogExplore />
    </>
  );
}
