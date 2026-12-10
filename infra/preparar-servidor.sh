#!/usr/bin/env bash
# Crea /srv/sci/.env con secretos nuevos y aleatorios, y las carpetas de datos.
# Es idempotente: si el .env ya existe no lo toca (así no se pierden las claves en uso).
#
#   sudo bash preparar-servidor.sh
set -euo pipefail

RAIZ=/srv/sci
ENV_FILE="$RAIZ/.env"
clave() { openssl rand -base64 36 | tr -d '/+=' | head -c 40; }

mkdir -p "$RAIZ"/datos/{postgres,demo,test,fru,fundasol}
# El usuario `node` de la imagen de la API (uid 1000) escribe los archivos subidos.
chown -R 1000:1000 "$RAIZ"/datos/{demo,test,fru,fundasol}

if [[ -f "$ENV_FILE" ]]; then
  echo "Ya existe $ENV_FILE: no se toca."
  exit 0
fi

{
  echo "# Generado por preparar-servidor.sh el $(date -Is). Contiene secretos."
  echo "POSTGRES_PASSWORD=$(clave)"
  echo
  echo "# Clave de API de Resend para el envío de correos (se saca del panel, no se genera aquí)."
  echo "# Vacía: las copias arrancan igual y escriben los enlaces en los registros."
  echo "RESEND_API_KEY="
  for inst in DEMO TEST FRU FUNDASOL; do
    echo
    echo "# --- $inst ---"
    echo "${inst}_DB_PASSWORD=$(clave)"
    echo "${inst}_JWT_AUTH=$(clave)"
    echo "${inst}_JWT_RECOVERY=$(clave)"
    echo "${inst}_JWT_REFRESH=$(clave)"
    echo "${inst}_ADMIN_PASSWORD=$(clave)"
  done
} > "$ENV_FILE"

chmod 640 "$ENV_FILE"
echo "Creado $ENV_FILE. Falta agregar a mano:"
echo "  - Los correos de los administradores: DEMO_ADMIN_EMAIL=, TEST_ADMIN_EMAIL=, FRU_ADMIN_EMAIL=, FUNDASOL_ADMIN_EMAIL="
echo "  - RESEND_API_KEY= para el envío de correos (ver correo-resend.md)"
