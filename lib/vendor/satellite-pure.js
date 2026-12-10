// satellite.js without its WebAssembly builds. The package entry re-exports a multi-thread WASM
// loader whose worker points back at its own file, which makes the production build never finish.
// next.config.ts points the "satellite.js" import here; the app only uses the plain JS functions.
export * as constants from '../../node_modules/satellite.js/dist/constants.js'
export { jday, invjday } from '../../node_modules/satellite.js/dist/ext.js'
export { twoline2satrec, json2satrec, alpha5ToNumber } from '../../node_modules/satellite.js/dist/io.js'
export { propagate, sgp4, gstime } from '../../node_modules/satellite.js/dist/propagation.js'
export { checkForDecay } from '../../node_modules/satellite.js/dist/propagation/check-for-decay.js'
export { dopplerFactor } from '../../node_modules/satellite.js/dist/dopplerFactor.js'
export {
  radiansToDegrees,
  degreesToRadians,
  degreesLat,
  degreesLong,
  radiansLat,
  radiansLong,
  geodeticToEcf,
  eciToGeodetic,
  eciToEcf,
  eciToEcfVelocity,
  ecfToEci,
  ecfToEciVelocity,
  ecfToLookAngles,
} from '../../node_modules/satellite.js/dist/transforms.js'
export { sunPos } from '../../node_modules/satellite.js/dist/sun.js'
export * from '../../node_modules/satellite.js/dist/shadow.js'
export { SatRecError } from '../../node_modules/satellite.js/dist/propagation/SatRec.js'
export * from '../../node_modules/satellite.js/dist/common-types.js'
