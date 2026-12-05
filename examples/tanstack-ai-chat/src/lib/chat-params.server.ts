import { chatParamsFromRequest } from "@tanstack/ai";

/**
 * Reads the AG-UI run that `useChat` sends. `chatParamsFromRequest` throws a
 * 400 `Response` for a body that is not a chat run; this returns it instead,
 * so the route can answer 400 rather than 500.
 */
export async function readChatParams(request: Request) {
  try {
    return await chatParamsFromRequest(request);
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
}
