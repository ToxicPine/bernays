{
  description = "[bernays] Development environment";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-25.11";
    nixpkgs-unstable.url = "github:nixos/nixpkgs/nixpkgs-unstable";
    # The current nix-systems default and unstable nixpkgs dropped Intel Macs.
    systems.url = "github:nix-systems/default/da67096a3b9bf56a91d16901293e51ba5b49a27e";
    bun2nix = {
      url = "github:nix-community/bun2nix";
      inputs.nixpkgs.follows = "nixpkgs";
      inputs.systems.follows = "systems";
      inputs.flake-parts.follows = "flake-parts";
    };
    flake-parts.url = "github:hercules-ci/flake-parts";
  };

  outputs = inputs@{ flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = import inputs.systems;

      perSystem = { inputs', system, ... }:
        let
          pkgs = import inputs.nixpkgs {
            inherit system;
            config.allowUnfree = true;
          };
          tools = if system == "x86_64-darwin" then pkgs else import inputs.nixpkgs-unstable {
            inherit system;
            config.allowUnfree = true;
          };

          bun2nix = inputs'.bun2nix.packages.default;
          playwrightModule = import ./flake-parts/playwright.nix;

        in
        {
          checks.shellcheck = pkgs.runCommand "check-nix-launcher" {
            nativeBuildInputs = [ pkgs.shellcheck ];
          } ''
            shellcheck --norc --enable=all --severity=style --extended-analysis=true -ax ${./nix}
            touch "$out"
          '';

          checks.typecheck = tools.stdenvNoCC.mkDerivation {
            name = "bernays-typecheck";
            src = ./.;
            nativeBuildInputs = [ tools.bun bun2nix.hook ];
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
              tools.bun
              pkgs.csvlens
              pkgs.jq
              tools.deterministic-zip
              tools.claude-code
            ];
            shellHook = ''
              export ESBUILD=${pkgs.esbuild}/bin/esbuild
              export ZIP_TOOL=${tools.deterministic-zip}/bin/deterministic-zip
              alias bernays=just
            '';
          });
        };
    };
}
