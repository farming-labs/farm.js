import type { Tweet } from "react-tweet/api";

const avatar =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#1d9bf0"/></svg>',
  );

// The shape Twitter's syndication API returns, trimmed to what EmbeddedTweet reads. The avatar is a
// data URI so the page loads nothing from Twitter's CDN.
export const tweet: Tweet = {
  __typename: "Tweet",
  lang: "en",
  id_str: "1628832338187636740",
  created_at: "2023-02-23T18:31:46.000Z",
  text: "A tweet rendered by a server component, from fixture data.",
  display_text_range: [0, 58],
  entities: { hashtags: [], urls: [], user_mentions: [], symbols: [] },
  user: {
    id_str: "1",
    name: "Farm.js",
    screen_name: "farmjs",
    profile_image_url_https: avatar,
    profile_image_shape: "Circle",
    verified: false,
    is_blue_verified: false,
  },
  edit_control: {
    edit_tweet_ids: ["1628832338187636740"],
    editable_until_msecs: "1677179506000",
    is_edit_eligible: false,
    edits_remaining: "5",
  },
  isEdited: false,
  isStaleEdit: false,
  favorite_count: 42,
  conversation_count: 3,
  news_action_type: "conversation",
};
