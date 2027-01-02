"use client";

import { createAuthClient } from "better-auth/react";
import type { FarmAuthClientOptions, FarmAuthCredentials, FarmAuthSignUpInput } from "./types.js";

/**
 * Drops the pages that Farm.js's router fetched before the visitor signed in or out: they show what
 * the visitor saw then.
 */
function thenDropFetchedPages<T>(request: Promise<T>): Promise<T> {
  return request.finally(() => {
    const page = globalThis as { __FARM_SPA_ROUTER__?: { clearCache?(): void } };
    page.__FARM_SPA_ROUTER__?.clearCache?.();
  });
}

export function createFarmAuthClient(options: FarmAuthClientOptions = {}) {
  const client = createAuthClient(options);

  function signIn(input: FarmAuthCredentials) {
    return thenDropFetchedPages(client.signIn.email(input));
  }

  function signUp(input: FarmAuthSignUpInput) {
    return thenDropFetchedPages(client.signUp.email(input));
  }

  function signOut() {
    return thenDropFetchedPages(client.signOut());
  }

  function getSession() {
    return client.getSession();
  }

  function useAuth() {
    const state = client.useSession();

    return {
      user: state.data?.user ?? null,
      session: state.data?.session ?? null,
      isPending: state.isPending,
      isRefetching: state.isRefetching,
      error: state.error,
      refetch: state.refetch,
      signIn,
      signUp,
      signOut,
    };
  }

  return {
    signIn,
    signUp,
    signOut,
    getSession,
    useAuth,
  };
}

const defaultClient = createFarmAuthClient();

export const { getSession, signIn, signOut, signUp, useAuth } = defaultClient;

export type { FarmAuthClientOptions, FarmAuthCredentials, FarmAuthSignUpInput } from "./types.js";
