"use client";

import { useEffect, useRef, useState } from "react";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import type { DiscoveryJob } from "@/lib/discovery-jobs";
import type { SearchInput } from "@/lib/workflow";

type Action =
  | { kind: "resume" }
  | { kind: "start"; id: string; input: SearchInput }
  | { kind: "status"; id: string }
  | { kind: "cancel" | "retry"; id: string; attempt: number };

type SearchFailure = {
  message: string;
  recovery: Action | null;
  signIn: boolean;
};

const pollDelay = 1500;

function isPending(job: DiscoveryJob | null) {
  return job?.status === "queued" || job?.status === "running";
}

function describeFailure(error: unknown, action: Action): SearchFailure {
  const failure = error instanceof ProjectRequestError ? error : null;
  return {
    message: failure?.message ?? "We couldn’t connect to PenPal. Check your connection and try again.",
    recovery: !failure || failure.retryable ? action : null,
    signIn: failure?.status === 401,
  };
}

async function readJob(path: string, action: Action, signal: AbortSignal) {
  if (action.kind === "resume" || action.kind === "status") {
    return requestJson<{ job: DiscoveryJob | null }>(
      action.kind === "resume" ? path : "/api/jobs/" + action.id, { signal },
    );
  }

  return requestJson<{ job: DiscoveryJob }>(
    action.kind === "start" ? path : "/api/jobs/" + action.id + "/" + action.kind,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action.kind === "start"
        ? { id: action.id, search: action.input }
        : { attempt: action.attempt }),
      signal,
    },
  );
}

export function useDiscovery(projectId: string, title: string) {
  const path = "/api/projects/" + projectId + "/discovery";
  const [input, setInput] = useState<SearchInput>({
    action: "search", query: title, year: "all", access: "all", publication: "all",
  });
  const [job, setJob] = useState<DiscoveryJob | null>(null);
  const [lastSuccess, setLastSuccess] = useState<DiscoveryJob | null>(null);
  const [action, setAction] = useState<Action | null>({ kind: "resume" });
  const [failure, setFailure] = useState<SearchFailure | null>(null);
  const edited = useRef(false);
  const pending = isPending(job);
  const pendingId = pending ? job?.id : undefined;
  const pendingAttempt = pending ? job?.attempt : undefined;

  useEffect(() => {
    if (!action) return;
    const controller = new AbortController();
    const { signal } = controller;

    void readJob(path, action, signal).then(({ job: next }) => {
      if (signal.aborted) return;
      setJob(next);
      if (next?.status === "succeeded") setLastSuccess(next);
      if (next && action.kind === "resume" && !edited.current) setInput(next.input);
      setFailure(null);
    }).catch((error: unknown) => {
      if (!signal.aborted) setFailure(describeFailure(error, action));
    }).finally(() => {
      if (!signal.aborted) setAction(null);
    });

    return () => controller.abort();
  }, [action, path]);

  useEffect(() => {
    if (!pendingId || action || failure) return;
    const controller = new AbortController();
    const { signal } = controller;
    const check = { kind: "status", id: pendingId } as const;
    let timer = window.setTimeout(poll, pollDelay);

    async function poll() {
      try {
        const { job: next } = await readJob(path, check, signal);
        if (signal.aborted) return;
        setJob(next);
        if (next?.status === "succeeded") setLastSuccess(next);
        if (isPending(next) && next?.attempt === pendingAttempt) {
          timer = window.setTimeout(poll, pollDelay);
        }
      } catch (error) {
        if (!signal.aborted) setFailure(describeFailure(error, check));
      }
    }

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [action, failure, path, pendingAttempt, pendingId]);

  function run(next: Action) {
    setFailure(null);
    setAction(next);
  }

  return {
    input,
    edit(changes: Partial<SearchInput>) {
      edited.current = true;
      setInput((previous) => ({ ...previous, ...changes }));
    },
    job, lastSuccess, action, failure, pending,
    start(search: SearchInput) { run({ kind: "start", id: crypto.randomUUID(), input: search }); },
    cancel() { if (job) run({ kind: "cancel", id: job.id, attempt: job.attempt }); },
    retry() { if (job?.retryable) run({ kind: "retry", id: job.id, attempt: job.attempt }); },
    recover() { if (failure?.recovery) run(failure.recovery); },
    resume() { run({ kind: "resume" }); },
  };
}
