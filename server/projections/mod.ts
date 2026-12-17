// projections/mod.ts
// Event projections barrel

export { makeProjection, type Projection } from "./projection.ts";

export {
  createInjectorError,
  type Injector,
  type InjectorError,
  type InjectorErrorCode,
  makeInjector,
} from "./injector.ts";
