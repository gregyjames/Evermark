# Changelog

## [1.0.2](https://github.com/gregyjames/Evermark/compare/v1.0.1...v1.0.2) (2027-01-01)


### Bug Fixes

* **crypto:** enable SQLite secure_delete, in-memory temp_store, and sidecar cleanup ([#49](https://github.com/gregyjames/Evermark/issues/49)) ([1783a98](https://github.com/gregyjames/Evermark/commit/1783a9831a3b38beba53b0e5eaa0ab2d3712a069))
* **crypto:** harden vault encryption with BMKENC04, keyfile 2FA, and strict format mode ([#47](https://github.com/gregyjames/Evermark/issues/47)) ([d39fc82](https://github.com/gregyjames/Evermark/commit/d39fc82bd73ce15198ed388f8b0f45c507db7e95))
* **deps:** update zbus to 5.19.3 to resolve RUSTSEC-2026-0752 ([d9821d5](https://github.com/gregyjames/Evermark/commit/d9821d5f2e9669342e64b858e9b2659e1457dcde))
* **security:** harden process memory, page-lock derived keys, and zeroize secrets ([#50](https://github.com/gregyjames/Evermark/issues/50)) ([5d4dcbe](https://github.com/gregyjames/Evermark/commit/5d4dcbe338deb04b6ab66e56859c1d91fec8c765))

## [1.0.1](https://github.com/gregyjames/Evermark/compare/v1.0.0...v1.0.1) (2026-12-31)


### Bug Fixes

* block global shortcuts and file drops while vault is locked or closed ([d6bacb7](https://github.com/gregyjames/Evermark/commit/d6bacb7f32d3cb328b18cd4aff526622cc35085c))
* **bridge:** harden local HTTP bridge security ([#45](https://github.com/gregyjames/Evermark/issues/45)) ([6b971d5](https://github.com/gregyjames/Evermark/commit/6b971d54f484badd94b0930a436a2bc6252d8020))
* enable Tauri CSP and migrate frontend IPC off global __TAURI__ ([31b648b](https://github.com/gregyjames/Evermark/commit/31b648b4f5245684207713cf478c3401e22b3f81))
* **favicon:** prevent SSRF, stream bounded bodies, and guard image decoding ([#46](https://github.com/gregyjames/Evermark/issues/46)) ([55e3c15](https://github.com/gregyjames/Evermark/commit/55e3c15e7e15d670fb93a74e4cf6fc3c2c6624ad))
* flush store updates on reload and restore unrelated Cargo.lock links ([319d164](https://github.com/gregyjames/Evermark/commit/319d164e0c03f27e28ffea9855273b0fbe51e68a))
* guard async Inspector operations against bookmark and vault switches ([a9e6d9d](https://github.com/gregyjames/Evermark/commit/a9e6d9dae7ae9147c7aa1a98b1ddb0bb94a1e2fa))
* handle empty-title and filtered-out bookmarks in saveCreate metadata enrichment ([9af2005](https://github.com/gregyjames/Evermark/commit/9af20059898482426dbf7c34319f86418f6e464a))
* invalidate thumbnail cache and related links on external bookmark updates ([6131b62](https://github.com/gregyjames/Evermark/commit/6131b62c8ce58d1fc341e0b59797d148d52b39bc))
* restore keyboard focus on NeighborhoodGraphModal disposal ([c723393](https://github.com/gregyjames/Evermark/commit/c723393c7bfe911993065caf0e55430181374818))
* retry on AlreadyExists and only remove created temp files in atomic_write ([de7de4a](https://github.com/gregyjames/Evermark/commit/de7de4a1f5eb9c46458757a1e0d3b795d39b28f7))
* use unique 0o600 temp files with cleanup in crypto::atomic_write ([85e5e01](https://github.com/gregyjames/Evermark/commit/85e5e017df277d67216dc95629dcb2593013a01d))


### Performance Improvements

* guard always-mounted Inspector effects while closed ([621262e](https://github.com/gregyjames/Evermark/commit/621262e617878277fb752aef302ac7f279bfa624))
* lazy-load NotesModal and NeighborhoodGraphModal chunks ([17a40e5](https://github.com/gregyjames/Evermark/commit/17a40e5d196bb25e40fdade4d3a13695c1d1c245))
* scope dbGeneration bumps and thumbnailCache clears to database switches ([6c91843](https://github.com/gregyjames/Evermark/commit/6c91843c77ac26c9ae35811002337e02f2c518a3))

## 1.0.0 (2026-12-26)


### Features

* initial release under AGPLv3 ([df11f5f](https://github.com/gregyjames/Evermark/commit/df11f5f5f374b72c7d0572108284dc9d671ea743))

## Changelog
