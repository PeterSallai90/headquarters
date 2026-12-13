import { webAddress } from "../shared/run-rules.ts";

/** A link that opens a web address in a new tab. Only http and https addresses become a link. */
export default function OpenLink({ href, label }: { href: unknown; label: string }) {
  const address = webAddress(href);
  if (address === null) return <span>The registered address is not a valid web address.</span>;
  return (
    <a href={address} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}
