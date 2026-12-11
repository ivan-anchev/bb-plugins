// An author's avatar. On GitHub it is their profile image, fetched at 2x; the muted circle is the
// placeholder while it loads, and when it fails (an unknown login or an app without a profile image
// is a 404) it shows the login's two initials, so a failure shows no broken image and moves nothing.
// On GitLab it is always the initials: the plugin fetches nothing from GitLab, and a GitLab login
// sent to github.com would name a GitLab user to GitHub.
import { useState, type ReactNode } from "react";
import { parseRepo, type Repo } from "../../forge/repo.ts";
import { initialsOf } from "./initials.ts";

type Size = 16 | 20 | 24;

const SIZES = { 16: "size-4 text-[7px]", 20: "size-5 text-[8px]", 24: "size-6 text-[9px]" } as const satisfies Record<Size, string>;

/** The avatar of `login`, an author on `repo`'s forge. */
export function Avatar({ login, repo, size }: { login: string; repo: Repo; size: Size }) {
  return parseRepo(repo).forge === "github" ? <GitHubAvatar login={login} size={size} /> : <Circle size={size}><Initials login={login} /></Circle>;
}

/** A GitHub user's avatar, for data only gh reads (comments, reviewers), which is always GitHub's. */
export function GitHubAvatar({ login, size }: { login: string; size: Size }) {
  const [failed, setFailed] = useState(false);
  return (
    <Circle size={size}>
      {failed ? <Initials login={login} /> : <img src={`https://github.com/${login}.png?size=${size * 2}`} alt="" className="size-full" onError={() => setFailed(true)} />}
    </Circle>
  );
}

function Circle({ size, children }: { size: Size; children: ReactNode }) {
  return <span className={`grid shrink-0 place-items-center overflow-hidden rounded-full bg-muted font-medium text-muted-foreground ring-1 ring-border ${SIZES[size]}`}>{children}</span>;
}

const Initials = ({ login }: { login: string }) => (
  <span aria-hidden className="leading-none tracking-[0.02em]">
    {initialsOf(login)}
  </span>
);
