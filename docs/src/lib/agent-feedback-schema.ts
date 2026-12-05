// Plain JSON only: docs.config.ts imports this, so it ships to the browser with every docs
// page. The storage tables, which need @farming-labs/orm, are in agent-feedback-tables.ts.

/** At most this many `missingContext` and `docIssues` entries each are kept per submission. */
export const MAX_FEEDBACK_ISSUES = 20;

const text = (description: string, maxLength: number) => ({
  type: "string",
  maxLength,
  description,
});
const list = (description: string) => ({
  type: "array",
  items: text("One item.", 500),
  description: `${description} Only the first ${MAX_FEEDBACK_ISSUES} are kept.`,
});

/**
 * The `payload` agents send to `/api/docs?feedback=agent` and the docs MCP `submit_feedback`
 * tool: the docs engine's default fields, with length caps because the site stores what it
 * receives. The engine answers 400 for anything over a cap, before the site sees it.
 */
export const agentFeedbackPayloadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["task", "outcome"],
  properties: {
    task: text("What the agent was trying to do.", 1000),
    understanding: text('How well the docs helped, e.g. "clear" or "partial".', 200),
    outcome: text('What happened, e.g. "implemented" or "blocked".', 200),
    confidence: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description: "Confidence score from 0 to 1.",
    },
    neededCodeReading: {
      type: "boolean",
      description: "Whether the agent still needed to read the Farm.js source.",
    },
    missingContext: list("Details the docs did not give clearly enough."),
    docIssues: list("Specific problems found in the docs."),
    suggestedImprovement: text("A concrete suggestion for the page or its examples.", 2000),
  },
};
