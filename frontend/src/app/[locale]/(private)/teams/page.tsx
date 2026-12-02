import { Suspense } from "react";
import TeamsList from "@/features/teams/component/TeamsList";
import Loading01 from "@/features/template/component/Loading/Loading01";

export default function TeamsPage() {
  return (
    <Suspense fallback={<Loading01 />}>
      <TeamsList />
    </Suspense>
  );
}
