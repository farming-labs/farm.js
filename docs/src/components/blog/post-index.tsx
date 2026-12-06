"use client";

import { ArrowRight, Search, X } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import type { BlogPost } from "../../lib/blog";
import { ALL_CATEGORIES, blogCategories, filterBlogPosts } from "../../lib/blog";

const CATEGORY_PARAM = "category";
const QUERY_PARAM = "q";

/**
 * The index below "Latest posts": category chips and a search box above the featured post and the
 * list. With no filter the page looks as it always has; a filter swaps both for one list of the
 * matching posts. The filter lives in the URL (`?category=release&q=rust`) so a filtered view can
 * be shared, and the static HTML lists every post for visitors without JavaScript.
 */
export function BlogPostIndex({
  heading,
  posts,
  featured,
  featuredHref,
}: {
  /** The section heading. The filters share its rule, so they add no lines of their own. */
  heading: ReactNode;
  posts: readonly BlogPost[];
  /** The featured post's card, rendered by the page. */
  featured: ReactNode;
  featuredHref: string;
}) {
  const categories = useMemo(() => blogCategories(posts), [posts]);
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [query, setQuery] = useState("");

  // Read a shared filter after hydration, so the first client render matches the static HTML.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get(CATEGORY_PARAM)?.toLowerCase();
    if (fromUrl && categories.some((entry) => entry.id === fromUrl)) setCategory(fromUrl);
    setQuery(params.get(QUERY_PARAM) ?? "");
  }, [categories]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (category === ALL_CATEGORIES) url.searchParams.delete(CATEGORY_PARAM);
    else url.searchParams.set(CATEGORY_PARAM, category);
    if (query.trim()) url.searchParams.set(QUERY_PARAM, query);
    else url.searchParams.delete(QUERY_PARAM);
    if (url.href !== window.location.href)
      window.history.replaceState(window.history.state, "", url);
  }, [category, query]);

  const filtering = category !== ALL_CATEGORIES || query.trim() !== "";
  const matches = filtering ? filterBlogPosts(posts, { category, query }) : [];
  const clear = () => {
    setCategory(ALL_CATEGORIES);
    setQuery("");
  };
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
    }
  };

  return (
    <>
      <div className="blog-section-rule blog-filter-rule farm-full-rule">
        {heading}
        <div className="blog-filter" role="search" aria-label="Filter posts">
          <div className="blog-filter-categories" role="group" aria-label="Category">
            {[{ id: ALL_CATEGORIES, label: "All", count: posts.length }, ...categories].map(
              (entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="blog-filter-chip"
                  aria-pressed={category === entry.id}
                  onClick={() => setCategory(entry.id)}
                >
                  {entry.label}
                  <span className="blog-filter-count">{entry.count}</span>
                </button>
              ),
            )}
          </div>
          <label className="blog-filter-search">
            <Search aria-hidden size={13} strokeWidth={1.5} />
            <span className="sr-only">Search posts</span>
            <input
              type="search"
              placeholder="Search posts"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKeyDown}
            />
          </label>
        </div>
      </div>

      <p className="blog-filter-status" aria-live="polite">
        {filtering && (
          <>
            {matches.length === 1 ? "1 post" : `${matches.length} posts`}
            {category !== ALL_CATEGORIES &&
              ` in ${categories.find((entry) => entry.id === category)?.label}`}
            {query.trim() && ` matching “${query.trim()}”`}
            <button type="button" className="blog-filter-clear" onClick={clear}>
              <X aria-hidden size={11} strokeWidth={1.5} /> Clear
            </button>
          </>
        )}
      </p>

      {filtering ? (
        matches.length > 0 ? (
          <PostList posts={matches} />
        ) : (
          <div className="blog-filter-empty">
            <p>No posts match this filter.</p>
            <button type="button" className="blog-filter-clear" onClick={clear}>
              Show all posts
            </button>
          </div>
        )
      ) : (
        <>
          {featured}
          <PostList posts={posts.filter((post) => post.href !== featuredHref)} />
        </>
      )}
    </>
  );
}

function PostList({ posts }: { posts: readonly BlogPost[] }) {
  if (posts.length === 0) return null;
  return (
    <ul className="blog-post-list">
      {posts.map((post) => (
        <li key={post.href}>
          <a href={post.href}>
            <div className="blog-post-meta">
              <span className="blog-category" data-category={post.category}>
                {post.category}
              </span>
              <time dateTime={post.dateTime}>{post.date}</time>
            </div>
            <h3>{post.title}</h3>
            <p>{post.description}</p>
            <span className="blog-post-list-more">
              Read article <ArrowRight aria-hidden size={14} strokeWidth={1.5} />
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
