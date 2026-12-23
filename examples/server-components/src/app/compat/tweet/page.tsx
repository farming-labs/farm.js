import { EmbeddedTweet } from "react-tweet";
import { tweet } from "../../../server/compat-tweet";

export const dynamic = "force-dynamic";

// react-tweet's server EmbeddedTweet, from its react-server build, whose client parts (the
// "Copy link" button) import CSS modules. It renders fixture data rather than the fetching
// <Tweet id>, so CI does not depend on Twitter's API, which now answers 403 to every request.
export default function TweetPage() {
  return (
    <div data-testid="tweet">
      <EmbeddedTweet tweet={tweet} />
    </div>
  );
}
