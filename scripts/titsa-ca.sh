#!/usr/bin/env bash
# Сервер TITSA не надсилає проміжний сертифікат, тому Node відхиляє з'єднання.
# Беремо його за адресою із сертифіката сайту і довіряємо, лише якщо він підписаний системним кореневим.
set -euo pipefail
out=${1:?куди записати .pem}; host=www.titsa.com; tmp=$(mktemp -d)
openssl s_client -connect "$host:443" -servername "$host" </dev/null 2>/dev/null | openssl x509 -out "$tmp/leaf.pem"
url=$(openssl x509 -in "$tmp/leaf.pem" -noout -text | sed -n 's/.*CA Issuers - URI://p' | head -1)
case "$url" in http://*|https://*) ;; *) echo "Немає адреси проміжного сертифіката" >&2; exit 1;; esac
curl -fsS -m 20 --retry 3 -o "$tmp/ca" -- "$url"
openssl x509 -inform DER -in "$tmp/ca" -out "$tmp/ca.pem" 2>/dev/null || openssl x509 -in "$tmp/ca" -out "$tmp/ca.pem"
openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt "$tmp/ca.pem"
cp "$tmp/ca.pem" "$out"
