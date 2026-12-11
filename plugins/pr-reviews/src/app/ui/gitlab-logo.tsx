// GitLab's logo, the tanuki, in one colour (Simple Icons' artwork, CC0), for what links to or posts
// on GitLab, where GitHub's is bb's own. bb has no GitLab glyph, so app.tsx registers this one
// under GITLAB_LOGO, and every surface draws it by that name.

export const GITLAB_LOGO = "pr-reviews-gitlab-logo";

export function GitLabLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="m23.6 9.593-.033-.086L20.3.98a.851.851 0 0 0-.336-.405.875.875 0 0 0-1 .054.875.875 0 0 0-.29.44L16.47 7.818H7.538L5.332 1.07a.857.857 0 0 0-.29-.441.875.875 0 0 0-1-.054.859.859 0 0 0-.336.405L.433 9.502l-.032.086a6.066 6.066 0 0 0 2.012 7.01l.011.009.03.021 4.976 3.727 2.462 1.863 1.5 1.132a1.009 1.009 0 0 0 1.22 0l1.499-1.132 2.462-1.863 5.006-3.75.013-.009a6.068 6.068 0 0 0 2.008-7.003z" />
    </svg>
  );
}
