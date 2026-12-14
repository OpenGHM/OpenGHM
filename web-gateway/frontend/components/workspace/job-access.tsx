"use client";

import { createContext, useContext } from "react";

/**
 * What the person looking at a job page may do to it, which is not what the
 * page may show. Staff and administrators can open another person's job
 * (`job:view:any`), but only its owner may duplicate or delete it, and only
 * its owner or an administrator may publish it (`job:publish:any`): the
 * backend answers every one of those from anyone else with the 404 a missing
 * job gets, which the page would show as "no longer exists". So the page
 * offers none of them.
 */
export interface JobAccess {
  /** The job is the viewer's own: duplicate, delete. */
  owner: boolean;
  /** The viewer may publish it: its owner, or an administrator. */
  publisher: boolean;
}

const JobAccessContext = createContext<JobAccess>({ owner: true, publisher: true });

export function JobAccessProvider({ access, children }: { access: JobAccess; children: React.ReactNode }) {
  return <JobAccessContext.Provider value={access}>{children}</JobAccessContext.Provider>;
}

/** Everything is allowed outside a provider (the draft wizard, the design preview). */
export function useJobAccess(): JobAccess {
  return useContext(JobAccessContext);
}
