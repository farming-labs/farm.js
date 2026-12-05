import {
  belongsTo,
  boolean,
  datetime,
  defineSchema,
  hasMany,
  id,
  integer,
  model,
  string,
} from "@farming-labs/orm";

/**
 * Agent feedback about the docs, kept in the `feedback` storage mount on Farm.js Infra. One row
 * per submission, plus one row per missing piece of context or docs issue the agent listed, so
 * the pages that collect the most issues can be counted with SQL.
 */
export const feedbackSchema = defineSchema({
  agentFeedback: model({
    table: "agent_feedback",
    fields: {
      id: id(),
      page: string().nullable(),
      source: string().nullable(),
      locale: string().nullable(),
      task: string(),
      outcome: string(),
      understanding: string().nullable(),
      confidencePercent: integer().map("confidence_percent").nullable(),
      neededCodeReading: boolean().map("needed_code_reading").nullable(),
      suggestedImprovement: string().map("suggested_improvement").nullable(),
      createdAt: datetime().map("created_at").defaultNow(),
    },
    relations: {
      issues: hasMany("agentFeedbackIssue", { foreignKey: "feedbackId" }),
    },
  }),
  agentFeedbackIssue: model({
    table: "agent_feedback_issue",
    fields: {
      id: id(),
      feedbackId: string().map("feedback_id").references("agentFeedback.id"),
      kind: string(),
      text: string(),
    },
    relations: {
      feedback: belongsTo("agentFeedback", { foreignKey: "feedbackId" }),
    },
  }),
});
