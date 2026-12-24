import { createApiClients } from "@farm.js/core/client";
import { apiRoutes, type APIRouter } from "./api.generated";

// One module for both: `api` in server code, `apiClient` in the browser.
export const { api, apiClient } = createApiClients<APIRouter>({ routes: apiRoutes });
