#!/bin/sh
# Minimal Nixie launcher for Bernays. Use the binaries and rootless store
# layout from https://github.com/ToxicPine/nixie/tree/fix/macos-rootless-nix-2.35
set -eu

set -- --extra-experimental-features 'nix-command flakes' "$@"
if system_nix=$(command -v nix) && [ ! "${system_nix}" -ef "$0" ]; then
    exec "${system_nix}" "$@"
fi

revision=c095d9e51648e6384aca0f86620b5a86e6335db6
url="https://raw.githubusercontent.com/ToxicPine/nixie/${revision}/binaries/nix-2.35.2"
os=$(uname -s)
arch=$(uname -m)
case "${os}.${arch}" in
    Darwin.arm64) hash=156fbf0fd322fd393688eb0e40365a627fe06a6540b654df370dd2ce3c539b97 ;;
    Linux.x86_64) hash=739ecc60443090c78483505e129ad5b2c085bb2910257888cf65649bab13fbd2 ;;
    Linux.aarch64|Linux.arm64)
        arch=aarch64
        hash=09aa969fa3281d9235aab53381ef7026f2ba8aad0ffeb09e88895a1413c34420
        ;;
    *)
        printf 'No Nixie binary for %s %s. Install Nix to continue.\n' "${os}" "${arch}" >&2
        exit 1
        ;;
esac

fetch() (
    dest="${cache}/$2"
    if [ -x "${dest}" ]; then
        exit 0
    fi
    tmp=$(mktemp "${dest}.XXXXXX")
    trap 'rm -f "${tmp}"' EXIT
    curl --proto '=https' --tlsv1.2 -fsSL "${url}/$1" -o "${tmp}"
    if [ "${os}" = Darwin ]; then
        sum=$(shasum -a 256 < "${tmp}")
    else
        sum=$(sha256sum < "${tmp}")
    fi
    if [ "${sum%% *}" != "$3" ]; then
        printf 'Nixie checksum mismatch for %s\n' "$1" >&2
        exit 1
    fi
    chmod 700 "${tmp}"
    mv -f "${tmp}" "${dest}"
)

if [ "${os}" = Darwin ]; then
    cache="${HOME}/Library/Caches/nixie/${revision}"
    mkdir -p "${cache}" "${HOME}/Library/Nix"
    fetch libfakedir.dylib libfakedir.dylib 1b7178d912b2629f98a5adbb0a59f14a4508231a8a04e1687cc1c9248583c15b
else
    cache="${HOME}/.cache/nixie/${revision}/${arch}"
    root="${HOME}/.local/share/nix/root"
    mkdir -p "${cache}" "${root}"
    root=$(realpath "${root}")
    set -- --store "${root}" "$@"
    if [ -f /etc/pki/tls/certs/ca-bundle.crt ]; then
        export NIX_SSL_CERT_FILE=/etc/pki/tls/certs/ca-bundle.crt
    fi
fi
fetch "nix.${os}.${arch}" nix "${hash}"

if [ "${os}" = Darwin ]; then
    export NIX_SSL_CERT_FILE=/etc/ssl/cert.pem
    export FAKEDIR_PATTERN=/nix FAKEDIR_TARGET="${HOME}/Library/Nix/nix"
    export DYLD_INSERT_LIBRARIES="${cache}/libfakedir.dylib" DYLD_LIBRARY_PATH="${cache}"
    export _NIX_TEST_NO_SANDBOX=1
fi
exec "${cache}/nix" "$@"
