import Landing from "@/components/Landing";
import { sales } from "@/lib/sales";

export default function Home() {
  return <Landing open={sales().open} />;
}
