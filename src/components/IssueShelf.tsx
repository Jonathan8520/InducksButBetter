/** Une rangée de couvertures qui défile. */
import { Link } from "react-router-dom";
import type { IssueTile } from "../data/issues";
import { formatDate } from "../lib/format";
import { routes } from "../lib/routes";
import { Cover } from "./ui/Media";
import { Skeleton } from "./ui/States";

export function IssueShelf({ list }: { list: IssueTile[] | undefined }) {
  return (
    <div className="issue-shelf">
      {list
        ? list.map((it) => (
            <Link key={it.issuecode} to={routes.issue(it.issuecode, it.publicationcode)} className="issue-tile">
              <Cover img={it.img} alt="" seed={it.issuecode} />
              <span className="issue-tile__title">{it.publicationTitle}</span>
              <span className="issue-tile__n num">{it.number}</span>
              <span className="issue-tile__date">{formatDate(it.date, "short")}</span>
            </Link>
          ))
        : Array.from({ length: 8 }, (_, i) => (
            <div className="issue-tile" key={i}>
              <Skeleton w="100%" h={190} r={3} />
              <Skeleton w="80%" h={12} />
            </div>
          ))}
    </div>
  );
}
