{
  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-25.11";
    nixpkgs-unstable.url = "github:nixos/nixpkgs/nixpkgs-unstable";
    bun2nix = {
      url = "github:nix-community/bun2nix";
      inputs.nixpkgs.follows = "nixpkgs-unstable";
      inputs.flake-parts.follows = "flake-parts";
    };
    flake-parts.url = "github:hercules-ci/flake-parts";
  };

  outputs = inputs@{ flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" "x86_64-darwin" ];

      perSystem = { config, self', inputs', system, ... }:
        let
          pkgs = import inputs.nixpkgs {
            inherit system;
            config.allowUnfree = true;
          };
          unstablePkgs = import inputs.nixpkgs-unstable {
            inherit system;
            config.allowUnfree = true;
          };

          bun2nix = inputs'.bun2nix.packages.default;
          playwrightModule = import ./flake-parts/playwright.nix;

        in
        {
          checks.typecheck = unstablePkgs.stdenvNoCC.mkDerivation {
            name = "bernays-typecheck";
            src = ./.;
            nativeBuildInputs = [ bun2nix.hook ];
            bunDeps = bun2nix.fetchBunDeps { bunNix = ./bun.nix; };
            dontRunLifecycleScripts = true;
            buildPhase = "bun run --bun check";
            installPhase = "touch $out";
          };

          devShells.default = pkgs.mkShell ((playwrightModule { inherit pkgs; }) {
            nativeBuildInputs = [
              pkgs.just
              pkgs.flyctl
              pkgs.nodejs
              pkgs.esbuild
              unstablePkgs.bun
              pkgs.csvlens
              pkgs.jq
              pkgs.deterministic-zip
              unstablePkgs.claude-code
            ];
            shellHook = ''
              export ESBUILD=${pkgs.esbuild}/bin/esbuild
              export ZIP_TOOL=${pkgs.deterministic-zip}/bin/deterministic-zip
              alias bernays=just

              if [ ! -d .agents/skills/ambit-bernays ]; then
                mkdir -p .agents/skills
                ${pkgs.git}/bin/git clone --quiet https://github.com/ToxicPine/ambit-bernays.git .agents/skills/ambit-bernays
              fi
            '';
          });
        };
    };
}
