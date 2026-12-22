# WorldSim spike results (WASM in Node v22.16.0)

### Cross-check vs Heat Transfer JS core (physics.js)

| check | max abs difference |
|---|---|
| erf, Rust port vs PH.erf on [-3,3] | 0.00e+0 |
| plane wall Bi=0.5, Fo=0.2: Rust series vs PH.thetaSeries | 0.00e+0 |
| plane wall Bi=0.5, Fo=0.2: WASM solver N=160 vs PH.thetaSeries | 1.00e-6 |
| plane wall Bi=1, Fo=0.2: Rust series vs PH.thetaSeries | 0.00e+0 |
| plane wall Bi=1, Fo=0.2: WASM solver N=160 vs PH.thetaSeries | 1.76e-6 |
| plane wall Bi=10, Fo=0.2: Rust series vs PH.thetaSeries | 0.00e+0 |
| plane wall Bi=10, Fo=0.2: WASM solver N=160 vs PH.thetaSeries | 5.43e-6 |

### Validation cases in WASM (SDIRK3 adaptive)

| case | N | tol | max error | steps |
|---|---|---|---|---|
| 1D slab fixed | 160 | 1e-10 | 2.251e-5 | 8371 |
| 2D plate | 40 | 1e-8 | 4.640e-4 | 1458 |
| semi-infinite | 320 | 1e-10 | 3.169e-5 | 7674 |
| wall conv Bi=1 | 160 | 1e-10 | 1.764e-6 | 2837 |
| 2D steady sine | 160 | 0 | 4.741e-5 | 0 |

### Timing (WASM)

| workload | ms | steps | CG iters | checksum |
|---|---|---|---|---|
| plate 128² SDIRK3 adaptive tol 0.000001 | 3639.9 | 423 | 7131 | 4029.943422 |
| plate 256² SDIRK3 adaptive tol 0.000001 | 23100.3 | 489 | 11745 | 16117.837504 |
| plate 256² BE 100 fixed steps | 5206.4 | 100 | 3409 | 16204.340632 |
