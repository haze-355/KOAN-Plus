import { lazy, Suspense, type ComponentProps } from "react";
import { Startup } from "./AppBrand";

const Transfer = lazy(() => import("./MfaTransfer").then(module => ({ default: module.MfaTransfer })));

export function MfaTransfer(props: ComponentProps<typeof Transfer>) {
  return <Suspense fallback={<Startup />}><Transfer {...props} /></Suspense>;
}
