# Especificación y Catálogo de Endpoints del Backend SCI

Este documento centraliza y detalla todos los endpoints disponibles en el backend del Sistema de Comando de Incidentes (SCI) para el equipo de desarrollo de Frontend (Web y Móvil).

---

## 1. Reglas de Negocio, Roles y Matriz de Permisos

### 1.1 Jerarquía de Roles de Sistema

> **Convención Estándar de Roles**: En el sistema SCI, todos los roles se definen, almacenan y transmiten de manera estandarizada en **minúsculas**: `suadmin`, `admin`, `manager`, `advanced`, `basic`. Tanto en la base de datos como en los payloads JSON (`"role": "admin"`), parámetros de consulta (`attr=role&value=admin`) y decoradores de acceso, se emplea siempre este estándar.

| Rol | Alcance y Facultades | Restricciones |
|:---|:---|:---|
| **`suadmin`** | Super Administrador del Sistema. Nivel jerárquico máximo. Puede crear, listar, modificar y eliminar cualquier entidad o usuario (incluyendo usuarios con rol `admin`). Acceso exclusivo a endpoints de auditoría con marcas temporales de sistema (`GET /api/user/admin/all`). | Ninguna. |
| **`admin`** | Gestión administrativa de la plataforma. Puede crear, listar, modificar y eliminar usuarios (`admin`, `manager`, `advanced`, `basic`) y recursos del sistema. | **No puede** crear, ver en listados, consultar por ID, modificar, cambiar de estado ni eliminar usuarios con rol `suadmin`, ni promover a otros usuarios al rol `suadmin`. |
| **`manager`** | Gestión operativa total del sistema y recursos. Puede gestionar emergencias, equipamiento, asignaciones, cambiar la disponibilidad operativa de usuarios (`PATCH /api/user/status/:id`) y actualizar grados institucionales del personal por lote o individual (`PATCH /api/user/grades`). | **No puede** crear nuevos usuarios ni eliminarlos de la base de datos. No puede modificar roles de sistema ni interactuar con usuarios `admin` o `suadmin`. |
| **`advanced`** | Gestión operativa de emergencias, incidentes, bitácoras, formularios y recursos. | **No puede** crear, activar, desactivar ni eliminar usuarios. |
| **`basic`** | Operador táctico de campo. Solo gestiona la información de la emergencia en la que está activamente asignado según su rol/cargo SCI. | Solo accede a recursos de emergencias donde participa. |

> **Distinción Clave: Estado de Cuenta (`isActive`) vs Disponibilidad Operativa (`isOperational`)**:
> - **`isActive` (Estado de Cuenta / Acceso)**: Define si el usuario tiene permitido iniciar sesión en la plataforma (`true`) o si su cuenta está inactiva/suspendida/pendiente de activación por correo (`false`). Si `isActive = false`, el backend rechaza el login (`401 Unauthorized`).
> - **`isOperational` (Disponibilidad Operativa en Emergencias / Guardia)**: Define si el usuario se encuentra **en servicio / de guardia activa** (`true`) o **fuera de servicio / descanso** (`false`) para ser convocado a unidades de emergencia. **Un usuario con `isOperational = false` SÍ puede iniciar sesión e interactuar con la plataforma.**

---

### 1.2 Permisos Comunes Dentro de una Emergencia

Todo usuario asignado a una emergencia (sin importar si su rol de sistema es `basic`, `advanced`, `manager`, `admin` o `suadmin`) tiene permiso para:
1. **Registrar acciones en bitácora (`Action`)**: Registrar sus propios eventos y novedades operativas.
2. **Registrar y gestionar víctimas (`Victim` & `Registration`)**: Registrar datos de lesionados y triage START/SALT.
3. **Gestionar recursos (`Resource`)**: Solicitar despacho y registrar utilización de equipamiento asignado al incidente.

---

### 1.3 Reglas Específicas del Sistema de Comando de Incidentes (SCI)

1. **Comandante de Incidente (CI)**:
   - Es el responsable exclusivo del **Formulario 201** (creación, edición y finalización).
   - Es el encargado de la **Evaluación Inicial** preliminar del incidente (`GET/POST/PATCH /api/emergency/:id/assessment`).
   - Tiene facultad para crear y finalizar el **Formulario 207**.
   - Puede asignar personal a la emergencia y definir sus cargos SCI (`/api/attend`).
   - **Elevación Táctica**: Si un usuario con rol de sistema `basic` o `advanced` ocupa el cargo SCI de *Comandante de Incidente* activo en una emergencia, obtiene automáticamente facultades de gestión sobre los recursos y formularios de dicho incidente (equivalente a `manager`), limitadas estrictamente al ámbito de esa emergencia.
   - **Protección de CI Activo**: El Comandante de Incidente en ejercicio no puede ser modificado ni desmovilizado a través de los endpoints ordinarios de personal (`PATCH/DELETE /api/attend/:id`). El cambio de mando debe gestionarse mediante los endpoints específicos de asignación o traspaso.

2. **Asignación de CI vs Traspaso de Mando Formal**:
   - **Asignación de Comandante (`POST /api/emergency/:id/attend/assign-commander`)**:
     - Utilizado para establecer o corregir la designación inicial del CI oficial (por ejemplo, cuando quien creó la emergencia en el sistema no es el oficial a cargo en terreno, o para fijar al primer CI sin ceremonia de traspaso).
     - **No requiere** que el Formulario 201 esté finalizado.
     - **No genera** historial de traspaso táctico ni registro formal de cambio de mando en la bitácora.
     - Si el CI anterior era el creador asignado automáticamente, actualiza o reemplaza la asignación de mando.
     - **Acceso**: Roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **creador** de la emergencia.
   - **Traspaso de Mando Formal (`POST /api/emergency/:id/attend/transfer-command`)**:
     - Ceremonia táctica de relevo de mando operativo durante la evolución del incidente.
     - **Regla estricta de F201**: Requiere obligatoriamente que **todos los Formularios 201 activos estén previamente finalizados** (`isFinalized = true`). Si existe un F201 en borrador o editable, el backend rechaza el traspaso (`400 Bad Request`).
     - **Historial cronológico de comandantes**: Da por concluido el período del CI saliente marcando su registro de asignación como inactivo (`isActive = false`) y crea un nuevo registro activo para el nuevo Comandante de Incidente. Si un bombero asume la comandancia en múltiples períodos distintos dentro del mismo incidente, cada mandato queda registrado independientemente.
     - **Bitácora**: Registra automáticamente la acción formal de traspaso en la bitácora del incidente (`ActionEntity`).
     - **Acceso**: Roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **Comandante de Incidente activo** de la emergencia.

3. **Líder de Unidad Médica (`medical_unit_leader`)**:
   - Tiene permiso expreso para crear y gestionar el **Formulario 207** (`POST /api/emergency/:id/form207`), además de los roles `manager`, `advanced` y el Comandante de Incidente.

4. **Asignación de Personal y Rol por Defecto**:
   - Al incorporar un nuevo miembro a la emergencia sin especificar cargo, el rol SCI por defecto es **Equipo de Ataque (`EQ-ATK`)**.

5. **Regla Especial del Creador de la Emergencia**:
   - Al crearse una emergencia, el usuario creador asume **automáticamente** la función de Comandante de Incidente inicial (creando su registro correspondiente en `attend`).
   - **Potestad Permanente del Creador**: Aun cuando el mando de CI sea transferido a otro usuario, el creador conserva de forma permanente la potestad de añadir y convocar personal a la emergencia (`POST /api/attend`, `PATCH /api/attend/:id`, `DELETE /api/attend/:id`) por su condición originadora del incidente, sin importar si su rol institucional global es `basic` o `advanced`.

6. **Convención de Estructura del Organigrama (`level` y `weight`)**:
   - En el catálogo de cargos (`ChargeEntity`), la jerarquía del organigrama se define sin dependencias jerárquicas rígidas padre-hijo, permitiendo una representación visual limpia:
     - **`level` (1 a 5)**: Orden **vertical** — define la fila o estrato jerárquico del cargo en el diagrama (1 = Mando/CI, 2 = Staff de Comando, 3 = Secciones, 4 = Ramas/Divisiones/Grupos, 5 = Unidades/Equipos de Ataque).
     - **`weight` (decimal)**: Orden **horizontal** dentro de cada fila `level` (a menor valor numérico, más a la izquierda se posiciona). Los valores de `weight` solo se comparan entre cargos del mismo `level`.
     - El frontend agrupa los cargos asignados (`attends`) por `level` y los ordena internamente por `weight`, omitiendo filas vacías.

7. **Formularios Activos y Eliminación**:
   - En esta fase existen el **Formulario 201** (Resumen del Incidente) y el **Formulario 207** (Registro de Víctimas).
   - **Eliminación Lógica**: No se realiza eliminación física en formularios ni asignaciones (`isDeleted = true`). La eliminación de un Formulario 201 solo puede ser ejecutada por usuarios con rol `admin`, `suadmin` o por el **Comandante de Incidente activo** de la emergencia.

---

## 1.4 Fechas, horas y zona horaria

- **Todo instante se guarda y viaja en UTC**: `createdAt`/`updatedAt`, y los pares `date` + `hour` de emergencias, acciones de bitácora, asignaciones (`attend`) y registros de triage. El backend corre con el proceso fijado en UTC (`src/config/timezone.ts`), así que lo que genera también es UTC.
- **Los clientes convierten**: al mostrar, de UTC a la zona de la institución; al enviar lo que escribe el usuario, de la zona local a UTC.
- **Fechas de calendario** sin hora (`date` del F201 y del F207) son un día de calendario de la institución y **no se convierten**.
- **Zona horaria de la institución**: variable `APP_TIMEZONE` (IANA, por defecto `America/La_Paz`, UTC-4).
- Cada **emergencia** guarda la zona con la que se registró (`timezone`, no editable). Sirve para mostrar y para agrupar reportes aunque la configuración cambie después.

#### `GET /api/config/public`
- **Descripción**: Configuración no sensible para los clientes web y móvil.
- **Acceso**: Público (sin token).
- **Response (200)**: `{ "timezone": "America/La_Paz", "utcOffset": "-04:00" }`

---

## 2. Formato Estándar de Respuesta API

Todas las respuestas del backend siguen la estructura JSON con propiedades en **`camelCase`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Mensaje descriptivo opcional",
  "data": { ... },
  "meta": {
    "total": 100,
    "limit": 10,
    "offset": 0
  }
}
```

En caso de error:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Descripción del error",
  "error": "Bad Request",
  "traceId": "c3b9bbf4-41a6-4820-abd4-9df61a2d6356",
  "timestamp": "2026-08-19T20:30:00.000Z",
  "path": "/api/emergency"
}
```

---

### 2.1 Estándar de Filtros Combinados y Parámetros de Consulta (Query Params)

Para permitir que el Frontend gestione tablas interactivas con filtros múltiples simultáneos (sin tener que limpiar filtros ni realizar filtrados en cliente que rompan la paginación del servidor), el backend soporta **filtros combinados nativos en el servidor**:

| Parámetro | Tipo | Descripción | Ejemplo |
| :--- | :--- | :--- | :--- |
| **`limit`** | `number` | Cantidad máxima de registros por página. | `limit=10` |
| **`offset`** | `number` | Desplazamiento / salto de registros para paginación. | `offset=0` |
| **`order`** | `string` | Dirección de ordenamiento cronológico (`ASC` o `DESC`). | `order=DESC` |
| **`search`** | `string` | **Búsqueda global por texto libre**. Busca coincidencias parciales (insensible a mayúsculas/minúsculas) en nombre, apellido y correo simultáneamente. | `search=juan` |
| **`name`** | `string` | Filtro específico por nombre de pila (coincidencia parcial `ILIKE`). | `name=Diego` |
| **`lastName`** | `string` | Filtro específico por apellido (coincidencia parcial `ILIKE`). | `lastName=Silva` |
| **`email`** | `string` | Filtro específico por correo electrónico (coincidencia parcial `ILIKE`). | `email=@sci.local` |
| **`role`** | `string` | Filtro exacto por rol institucional en minúsculas (`suadmin`, `admin`, `manager`, `advanced`, `basic`). | `role=admin` |
| **`grade`** | `string` | Filtro específico por grado institucional (coincidencia parcial). | `grade=Capitán` |
| **`isActive`** | `boolean` | Filtro por estado de cuenta en plataforma (`true` = habilitada para login, `false` = suspendida/inactiva). Acepta strings `"true"`/`"false"`. | `isActive=true` |
| **`isOperational`**| `boolean` | Filtro por disponibilidad operativa de guardia (`true` = en servicio, `false` = fuera de servicio). Acepta strings `"true"`/`"false"`. | `isOperational=true` |
| **`attr` & `value`**| `string` | Par clave-valor dinámico soportado por **retrocompatibilidad** con código cliente existente. | `attr=name&value=juan` |

#### Ejemplos de Consultas Combinadas para el Frontend:
1. **Búsqueda global por texto + Rol + Estado Operativo**:
   ```http
   GET /api/user?search=diego&role=admin&isOperational=true&limit=10&offset=0
   ```
2. **Filtrar personal de guardia disponible con rol específico**:
   ```http
   GET /api/user?role=basic&isActive=true&isOperational=true
   ```
3. **Buscar bomberos por grado y nombre**:
   ```http
   GET /api/user?name=Carlos&grade=Teniente
   ```
4. **Listar cuentas inactivas para modal de reenvío de activación**:
   ```http
   GET /api/user?isActive=false
   ```

---

## 3. Catálogo Detallado de Endpoints

### 3.1 Módulo de Autenticación (`/api`)

#### `POST /api/login`
- **Descripción**: Inicia sesión mediante correo y contraseña. Retorna Access Token JWT y Refresh Token.
- **Acceso**: Público (Rate limit: 5 req/min).
- **Body**:
  ```json
  {
    "email": "admin@sci.local",
    "password": "Password123*"
  }
  ```
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "data": {
      "user": { "id": "uuid", "name": "Admin", "lastName": "Sistema", "role": "suadmin", "email": "admin@sci.local", "isActive": true },
      "accessToken": "eyJhbG...",
      "refreshToken": "d8e3b..."
    }
  }
  ```

#### `POST /api/refresh-token`
- **Descripción**: Rota y genera un nuevo Access Token a partir de un Refresh Token válido.
- **Acceso**: Público (Rate limit: 10 req/min).
- **Body**:
  ```json
  {
    "refreshToken": "d8e3b..."
  }
  ```
- **Response (200)**: Retorna nuevo par de `accessToken` y `refreshToken`.

#### `POST /api/activate`
- **Descripción**: Valida el token de activación enviado por correo, establece la nueva contraseña indicada por el usuario y activa la cuenta (`isActive = true`).
- **Acceso**: Público (Rate limit: 10 req/min).
- **Body**:
  ```json
  {
    "token": "550e8400-e29b-41d4-a716-446655440000",
    "password": "NuevaPassword123!"
  }
  ```
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Cuenta activada exitosamente. Ya puedes iniciar sesión.",
    "data": {
      "message": "Cuenta activada exitosamente. Ya puedes iniciar sesión."
    }
  }
  ```

> **Retirados**: `POST /api/resend-activation`, `POST /api/checkToken` y `POST /api/expiredToken`.
> El primero identificaba por correo y respondía distinto según la cuenta existiera, estuviera activa
> o no, así que servía para averiguar qué correos están registrados; su reemplazo es
> [`POST /api/user/:id/resend-activation`](#post-apiuseridresend-activation), solo para
> administradores. Los otros dos recibían el token por *query string*, donde queda escrito en los
> registros de acceso del proxy, y el front no los usaba.

---

### 3.2 Módulo de Usuarios (`/api/user`)

#### `POST /api/user`
- **Descripción**: Crea un nuevo usuario en la plataforma.
  - **Carga de Imagen de Perfil (`urlImage` / `file`)**:
    - **Formatos de envío soportados**: `application/json` (con URL externa o preexistente en `urlImage`) o `multipart/form-data` adjuntando el archivo en el campo **`file`**.
    - **Formatos de archivo permitidos**: JPEG (`image/jpeg`), PNG (`image/png`), WebP (`image/webp`).
    - **Almacenamiento**: La imagen se almacena en el servidor (`data/uploads/profiles/`) asignando un identificador único (UUID). La ruta pública resultante guardada en la base de datos es `/api/user/image/:filename`.
    - **Tolerancia a Fallos (Fault Tolerance)**: Si por cualquier motivo la subida o guardado de la imagen falla (ej. error de disco, I/O o formato no procesable), **la creación del usuario NO se aborta ni se revierte**. El backend captura el error de forma segura, registra un log de advertencia, asigna `urlImage: null` y procede a crear el usuario retornando `201 Created`.
  - **Estado de activación (`isActive`)**: Controlado por la variable de entorno `REQUIRE_EMAIL_ACTIVATION`. Si es `false` (o no está definida), el usuario nace directamente activo (`isActive = true`). Si es `true`, nace inactivo (`isActive = false`) y se envía correo con token de activación. Puede sobreescribirse enviando `isActive` explícitamente en el body.
  - **Disponibilidad operativa (`isOperational`)**: Por defecto `true` (en servicio).
  - **Contraseña inicial (`password`)**: Es **opcional** (si no se provee, el backend genera una contraseña temporal aleatoria).
  - **Restricción de rol**: Un `admin` no puede crear usuarios con rol `suadmin` (`403 Forbidden`). Solo `suadmin` puede crear `suadmin`.
- **Acceso**: Requiere autenticación (`admin` o `suadmin`).
- **Headers**:
  - `Content-Type: application/json` (envío estándar) o `multipart/form-data` (si se envía imagen adjunta en `file`).
- **Body (`application/json`)**:
  ```json
  {
    "name": "Juan",
    "lastName": "Pérez",
    "email": "juan.perez@sci.local",
    "password": "Password123*",
    "cellphone": "+56912345678",
    "grade": "Capitán",
    "birthdate": "1990-05-15",
    "role": "basic",
    "isOperational": true,
    "urlImage": "https://example.com/foto.jpg"
  }
  ```
- **Body (`multipart/form-data`)**:
  - `file`: *(archivo binario de imagen: .jpg, .png o .webp)*
  - `name`: `Juan`
  - `lastName`: `Pérez`
  - `email`: `juan.perez@sci.local`
  - `grade`: `Capitán`
  - `role`: `basic`
  - `isOperational`: `true`

#### `GET /api/user`
- **Descripción**: Lista usuarios del sistema con soporte para **filtros combinados múltiples en el servidor** (omite metadatos de auditoría `createdAt`/`updatedAt` y oculta al superusuario `suadmin` para roles no-suadmin). Retorna tanto `isActive` (estado de cuenta) como `isOperational` (en servicio / fuera de servicio).
- **Acceso**: `admin`, `manager`, `suadmin`.
- **Query Params**: Ver [Sección 2.1](#21-estándar-de-filtros-combinados-y-parámetros-de-consulta-query-params). Admite simultáneamente:
  - `limit` (número), `offset` (número), `order` (`ASC` o `DESC`).
  - `search` (búsqueda global en nombre, apellido o email).
  - `name`, `lastName`, `email`, `role`, `grade`.
  - `isActive` (`true` o `false`), `isOperational` (`true` o `false`).
  - `attr` y `value` (retrocompatibilidad).
- **Ejemplo**: `GET /api/user?search=juan&role=basic&isOperational=true&limit=10&offset=0`

#### `GET /api/user/admin/all`
- **Descripción**: Endpoint de auditoría para `suadmin` y `admin` con soporte para **filtros combinados múltiples en el servidor**. Retorna la lista completa de usuarios **incluyendo marcas de auditoría temporales** (`createdAt`, `updatedAt`). Si el consultante es `admin`, se filtran y ocultan los usuarios con rol `suadmin` (solo visibles si quien consulta es `suadmin`).
- **Acceso**: `suadmin`, `admin`.
- **Query Params**: Ver [Sección 2.1](#21-estándar-de-filtros-combinados-y-parámetros-de-consulta-query-params). Admite los mismos parámetros y filtros combinados que `GET /api/user`.
- **Ejemplo**: `GET /api/user/admin/all?role=admin&isActive=true&order=DESC`

#### `GET /api/user/me`
- **Descripción**: Obtiene el perfil completo del usuario autenticado actual.
- **Acceso**: Autenticado (`basic` o superior).

#### `PATCH /api/user/me/password`
- **Descripción**: Cambia la contraseña de la propia cuenta. Endpoint aparte de `PATCH /api/user/me` a propósito: **exige la contraseña actual**, así una sesión robada no puede cambiarla y dejar fuera a su dueño.
  - Rechaza (`400`) si la actual no coincide o si la nueva es igual a la actual.
  - Al cambiarla **se revocan todas las sesiones** del usuario: quien conociera la anterior no sigue dentro.
  - Apaga `mustChangePassword`. Es la única ruta (junto con `GET /api/user/me`, el cierre de sesión y la renovación de token) que se puede usar mientras esa marca está encendida.
- **Acceso**: Autenticado (`basic` o superior). Límite: 5 intentos/min.
- **Body**:
  ```json
  {
    "currentPassword": "MiClaveActual123",
    "newPassword": "MiClaveNueva456"
  }
  ```

#### `PATCH /api/user/me`
- **Descripción**: Actualiza los datos de identidad y contacto del perfil propio del usuario autenticado.
  - **Subida de imagen de perfil**: Soporta `multipart/form-data` con el campo `file`. Si se sube una nueva imagen, se guarda en el servidor local, se actualiza `urlImage` y se elimina automáticamente el archivo anterior en disco. También admite `application/json` con una URL manual en `urlImage`.
  - **Campos permitidos**: `name`, `lastName`, `cellphone`, `birthdate`, `urlImage` (o archivo en `file`).
  - **Campos protegidos (NO editables por el propio usuario)**: `email`, `grade`, `role`, `isActive`, `isOperational` (requieren gestión administrativa).
- **Acceso**: Autenticado (`basic` o superior).
- **Body (`application/json`)**:
  ```json
  {
    "name": "Juan",
    "lastName": "Pérez",
    "cellphone": "+56912345678",
    "birthdate": "1990-05-15",
    "urlImage": "/api/user/image/profile_abc.png"
  }
  ```
- **Body (`multipart/form-data`)**:
  - `file`: *(archivo de imagen binaria nuevo)*
  - `name`: `Juan`
  - `lastName`: `Pérez`
  - `cellphone`: `+56912345678`

#### `GET /api/user/image/:filename`
- **Descripción**: Sirve el archivo físico de la imagen de perfil almacenada en el backend.
  - **Acceso Público**: Este endpoint **NO requiere autenticación** (no necesita header `Authorization`), lo que permite usarlo directamente en etiquetas HTML `<img src="/api/user/image/..." />` o componentes de imagen de aplicaciones web y móviles.
  - **Formatos servidos**: `image/jpeg`, `image/png`, `image/webp`.
  - **Respuestas de error**: `404 Not Found` si el archivo solicitado no existe en el almacenamiento.
- **Ejemplo de URL**: `/api/user/image/profile_d7f955d8-3bb8-4bc7-b892-72049d564fa7.png`

#### `GET /api/user/:id`
- **Descripción**: Obtiene el detalle de un usuario específico por su ID.
  - **Restricción de rol**: Si el usuario consultado tiene rol `suadmin` y quien consulta no es `suadmin`, el backend responde con `404 Not Found` (garantizando opacidad del superusuario).
- **Acceso**: Autenticado.

#### `PATCH /api/user/:id`
- **Descripción**: Actualiza la configuración administrativa e institucional de una cuenta de usuario por parte de `admin` o `suadmin`.
  - **Regla de negocio sobre campos editables**:
    - **Permitidos para admin/suadmin**: `email`, `role`, `grade` (grado o jerarquía institucional), `isActive` (habilitar/suspender cuenta), `isOperational` (disponibilidad operativa), y opcionalmente imagen de perfil (`urlImage` o subida en `file` mediante `multipart/form-data`).
    - **`password` ya no se admite aquí**: un administrador no cambia la contraseña de otra persona. Solo asigna la inicial al crear la cuenta (`POST /api/user`), y quien la recibe está obligado a cambiarla en su primer ingreso. Después solo su dueño puede cambiarla, o se restablece por correo.
    - **Protegidos**: Los datos personales (`name`, `lastName`, `cellphone`, `birthdate`) los actualiza preferentemente el propio usuario en su perfil (`PATCH /api/user/me`).
  - **Corregir el correo de una cuenta sin activar**: si se cambia `email` y la cuenta sigue inactiva, el enlace de activación ya enviado **se invalida** y se manda una invitación nueva a la dirección corregida. La revocación ocurre antes de guardar, así que un fallo posterior deja la cuenta sin enlace, nunca con el anterior vivo en el buzón equivocado.
  - **Restricciones de rol**:
    - Un `admin` no puede modificar a un usuario con rol `suadmin` (`403 Forbidden`).
    - Un `admin` no puede asignar o promover a ningún usuario al rol `suadmin` (`403 Forbidden`).
- **Acceso**: Exclusivo `admin` / `suadmin`.
- **Body**:
  ```json
  {
    "email": "nuevo.correo@sci.local",
    "role": "advanced",
    "grade": "Teniente Segundo",
    "isActive": true,
    "isOperational": true
  }
  ```

#### `POST /api/user/:id/resend-activation`
- **Descripción**: Reenvía la invitación de una cuenta que todavía no se activó, con un enlace nuevo que **invalida el anterior**. Reemplaza al endpoint público `POST /api/resend-activation`, que identificaba por correo y respondía distinto según la cuenta existiera o no.
- **Acceso**: Exclusivo `admin` / `suadmin`.
- **Errores**: `400` si la cuenta ya está activa; `403` para cualquier otro rol; `404` si el usuario no existe o está oculto para quien llama.
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Invitación reenviada.",
    "data": { "message": "Invitación reenviada." }
  }
  ```

#### `PATCH /api/user/grades`
- **Descripción**: Actualización masiva o individual del grado institucional (`grade`) del personal en la unidad de emergencias (utilizado para ascensos periódicos o anuales por lotes de bomberos/brigadistas).
  - **Tolerancia a fallos parciales (Partial Success)**: El endpoint procesa todos los elementos de la solicitud. Si un usuario falla (ej: ID inexistente o permisos insuficientes), esa operación se reporta con `success: false` y su mensaje de error, pero **no interrumpe ni revierte los usuarios válidos del lote**.
  - **Restricciones de rol**:
    - `suadmin`: Puede actualizar el grado de cualquier usuario institucional.
    - `admin`: Puede actualizar el grado de cualquier usuario excepto cuentas `suadmin`.
    - `manager`: Puede actualizar el grado de personal operativo (`basic`, `advanced`, `manager`). No puede modificar el grado de cuentas `admin` ni `suadmin`.
- **Acceso**: `manager`, `admin`, `suadmin` (`@RolesAccess(ROLES.MANAGER)`).
- **Body (Modalidad A: Selección múltiple con el mismo grado)**:
  ```json
  {
    "userIds": [
      "d3b07384-d113-494e-9c8e-aa8939b4e12e",
      "a1c07384-d113-494e-9c8e-aa8939b4e12f"
    ],
    "grade": "Bombero Primero"
  }
  ```
- **Body (Modalidad B: Asignación heterogénea o individual)**:
  ```json
  {
    "users": [
      {
        "userId": "d3b07384-d113-494e-9c8e-aa8939b4e12e",
        "grade": "Capitán"
      },
      {
        "userId": "a1c07384-d113-494e-9c8e-aa8939b4e12f",
        "grade": "Teniente Primero"
      }
    ]
  }
  ```
- **Response (200 OK con desglose)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Actualización de grados institucionales procesada.",
    "data": {
      "summary": {
        "total": 3,
        "successful": 2,
        "failed": 1
      },
      "results": [
        {
          "userId": "d3b07384-d113-494e-9c8e-aa8939b4e12e",
          "success": true,
          "grade": "Bombero Primero",
          "message": "Grado institucional actualizado exitosamente."
        },
        {
          "userId": "e4c08495-e224-405f-0d9f-bb9040c5f23f",
          "success": false,
          "error": "No tienes permisos para modificar el grado de un usuario Super Administrador."
        },
        {
          "userId": "f5d19506-f335-416a-1e0a-cc0151d6a34a",
          "success": true,
          "grade": "Bombero Primero",
          "message": "Grado institucional actualizado exitosamente."
        }
      ]
    }
  }
  ```

#### `PATCH /api/user/status/:id`
- **Descripción**: Cambia la disponibilidad operativa en emergencias del usuario (`isOperational`: en servicio / de guardia vs fuera de servicio / descanso).
  - **Impacto en inicio de sesión**: Poner a un usuario "fuera de servicio" (`isOperational = false`) **NO** le impide iniciar sesión en la plataforma ni bloquea su cuenta (`isActive` se mantiene intacto).
  - **Compatibilidad**: Admite `{ "isOperational": false }` y mapea también `{ "isActive": false }` por retrocompatibilidad con clientes existentes.
  - **Restricción de rol**: Un `admin` o `manager` no puede activar ni desactivar a un usuario con rol `suadmin` (`403 Forbidden`).
- **Acceso**: `admin`, `manager`, `suadmin`.
- **Body**:
  ```json
  {
    "isOperational": false
  }
  ```

#### `DELETE /api/user/:id`
- **Descripción**: Desactivación lógica (soft delete) del usuario en la base de datos (`isDeleted = true`).
  - **Restricción de rol**: Un `admin` no puede eliminar a un usuario con rol `suadmin` (`403 Forbidden`).
- **Acceso**: Exclusivo `admin` / `suadmin`.

---

### 3.3 Módulo de Cargos SCI (`/api/charge`)

#### Convención de Jerarquía del Organigrama (`level` y `weight`)
El organigrama SCI se estructura dinámicamente mediante dos atributos en `ChargeEntity`:
- **`level` (entero 1 a 5)**: Ordenamiento **vertical**. Representa la fila o estrato jerárquico en la visualización:
  - `1`: Mando (Comandante de Incidente / `incident_commander`).
  - `2`: Staff de Comando (Oficial de Seguridad, Información Pública, Enlace).
  - `3`: Jefaturas de Sección (Operaciones, Planificación, Logística, Administración/Finanzas).
  - `4`: Direcciones de Rama, Divisiones y Grupos.
  - `5`: Líderes de Unidad, Equipos de Intervención y Equipos de Ataque (`EQ-ATK`).
- **`weight` (decimal, ej. `1.1`, `3.2`, `5.4`)**: Ordenamiento **horizontal** dentro de cada `level`.
  - A menor valor de `weight`, el nodo se posiciona más a la **izquierda** de la fila.
  - El valor de `weight` es relativo y **solo se evalúa entre cargos que compartan el mismo `level`** (no es global ni único entre niveles distintos).
  - **Sin relación rígida `parentId`**: El árbol táctico agrupa automáticamente los cargos activos (`attends`) por `level` y los ordena internamente por `weight`, descartando visualmente filas o niveles que no tengan personal asignado.

#### `POST /api/charge`
- **Descripción**: Registra un nuevo cargo en el organigrama del SCI respetando la convención `level` y `weight`.
- **Acceso**: `admin`, `suadmin`.
- **Body**:
  ```json
  {
    "name": "Líder de Unidad de Drones",
    "abbreviation": "LID-DRON",
    "level": 3,
    "weight": 5.4,
    "system_name": "drone_unit_leader"
  }
  ```

#### `GET /api/charge`
- **Descripción**: Lista todos los cargos estándar del organigrama SCI ordenados jerárquicamente por `level ASC, weight ASC`.
- **Acceso**: Autenticado (`basic` o superior).

#### `GET /api/charge/:id` | `GET /api/charge/name/:name`
- **Descripción**: Consulta de cargo por ID o por nombre.
- **Acceso**: Autenticado.

#### `PATCH /api/charge/:id` | `DELETE /api/charge/:id`
- **Descripción**: Modificación o eliminación lógica de un cargo.
- **Acceso**: `admin`, `suadmin`.

---

### 3.4 Módulo de Emergencias (`/api/emergency`)

#### `POST /api/emergency`
- **Descripción**: Crea una nueva emergencia con código correlativo `EMG-XXX` y estado inicial Pendiente (`p`).
  - **Auto-asignación de Comandante de Incidente inicial**: Dentro de la misma transacción, el backend asigna automáticamente al usuario creador como el Comandante de Incidente inicial (`incident_commander`), creando su registro correspondiente en `AttendEntity` y registrando el evento inicial en la bitácora (`ActionEntity`).
- **Acceso**: Autenticado.
- **Body**:
  ```json
  {
    "description": "Incendio estructural en sector industrial",
    "date": "2026-08-19",
    "time": "14:30",
    "coordinates_i": [-70.6506, -33.4372],
    "coordinates_pc": [-70.6510, -33.4375],
    "coordinates_e": [-70.6520, -33.4380]
  }
  ```

#### `GET /api/emergency`
- **Descripción**: Lista las emergencias registradas con paginación, ordenamiento y búsqueda global.
- **Acceso**: Autenticado.

#### `GET /api/emergency/:id`
- **Descripción**: Obtiene el detalle completo y exhaustivo de la emergencia con todas sus relaciones tácticas cargadas en un solo llamado:
  - `user`: Identidad del usuario creador/originador del incidente.
  - `initialAssessment`: Registro de Evaluación Inicial (o `null` si aún no ha sido completada).
  - `attends`: Lista del personal asignado y desplegado, con sus relaciones internas `user` (datos del bombero) y `charge` (datos del cargo SCI: `level`, `weight`, `name`, `systemName`). Excluye registros eliminados (`isDeleted = false`).
  - `form201`: Lista de Formularios 201 históricos y activos vinculados al incidente. Excluye registros eliminados (`isDeleted = false`).
- **Acceso**: Autenticado.
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "data": {
      "id": "e4b10738-d113-494e-9c8e-aa8939b4e12a",
      "code": "EMG-001",
      "description": "Incendio estructural en sector industrial",
      "state": "a",
      "date": "2026-08-19",
      "time": "14:30",
      "coordinates_i": [-70.6506, -33.4372],
      "user": {
        "id": "u1-uuid",
        "name": "Carlos",
        "lastName": "Mendoza",
        "email": "carlos.mendoza@sci.local"
      },
      "initialAssessment": {
        "id": "ia-uuid",
        "hazardAssessment": "Riesgo de colapso y propagación",
        "characterization": "Estructural / Químico",
        "initialObjectives": "Contención perimetral"
      },
      "attends": [
        {
          "id": "att-1-uuid",
          "isActive": true,
          "isDeleted": false,
          "user": {
            "id": "u1-uuid",
            "name": "Carlos",
            "lastName": "Mendoza"
          },
          "charge": {
            "id": "ch-ci-uuid",
            "name": "Comandante de Incidente",
            "abbreviation": "CI",
            "level": 1,
            "weight": 1.0,
            "system_name": "incident_commander"
          }
        }
      ],
      "form201": [
        {
          "id": "f201-1-uuid",
          "code": "F201-001",
          "isFinalized": false,
          "incidentName": "Incendio Sector Industrial Quilicura"
        }
      ]
    }
  }
  ```

#### `PATCH /api/emergency/:id`
- **Descripción**: Actualiza datos descriptivos o geográficos de la emergencia (solo si no se encuentra en estado `Finalizada`).
- **Acceso**: Comandante del Incidente activo o rol `manager`+ (`403` en otro caso). **Validado en el servidor** (antes solo lo ocultaba la web).

#### `PATCH /api/emergency/:id/state`
- **Descripción**: Transición del estado de la emergencia mediante máquina de estados (`p` Pendiente -> `a` Activa -> `f` Finalizada o `c` Cancelada).
- **Acceso**: Comandante del Incidente activo o rol `manager`+ (`403` en otro caso). **Validado en el servidor** (antes solo lo ocultaba la web). Reabrir una emergencia finalizada sigue exigiendo `manager`+.
- **Body**: `{ "state": "a" }`

#### `DELETE /api/emergency/:id`
- **Descripción**: Soft delete de la emergencia.
- **Acceso**: `admin`, `suadmin`.

#### `POST /api/emergency/:id/attend/assign-commander`
- **Descripción**: Asigna o corrige el Comandante de Incidente oficial de la emergencia de forma directa (por ejemplo, para fijar al primer oficial al mando o corregir la designación inicial sin ceremonia formal de relevo).
  - **No requiere** que el Formulario 201 esté finalizado.
  - **No genera** registro formal de traspaso en la bitácora ni abre historial de mandatos sucesivos.
  - Si el usuario designado ya tiene una asignación en la emergencia, actualiza su cargo a `incident_commander`. Si no estaba asignado, crea el nuevo registro `attend`.
- **Acceso**: Roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **creador** de la emergencia (`emergency.user.id === requesterId`).
- **Body (`application/json`)**:
  ```json
  {
    "commanderUserId": "d3b07384-d113-494e-9c8e-aa8939b4e12e"
  }
  ```
  *(Nota de flexibilidad frontend: el backend acepta indistintamente `"commanderUserId"` o `"userId"`).*
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Comandante de Incidente inicial asignado exitosamente.",
    "data": {
      "id": "e4b10738-d113-494e-9c8e-aa8939b4e12a",
      "code": "EMG-001",
      "description": "Incendio estructural en sector industrial",
      "state": "a",
      "user": { ... },
      "attends": [ ... ],
      "form201": [ ... ],
      "initialAssessment": { ... }
    }
  }
  ```
  *(Nota frontend: retorna la emergencia completa con sus relaciones actualizadas).*

#### `POST /api/emergency/:id/attend/transfer-command`
- **Descripción**: Ejecuta el **traspaso de mando formal** del Comandante de Incidente en una sola transacción atómica y segura:
  - **Regla de integridad F201**: Verifica que **no existan Formularios 201 activos sin finalizar**. Si existe un F201 con `isFinalized = false`, la operación se aborta con `400 Bad Request` indicando que debe finalizarse primero.
  - **Validación de identidad**: Impide transferir el mando a la misma persona que ya ejerce como CI activo (`409 Conflict`).
  - **Historial cronológico de comandantes**: Desactiva el `attend` del CI saliente (`isActive = false`), cerrando su período de comandancia, y crea un nuevo registro `attend` activo (`isActive = true`) para el nuevo CI. Esto garantiza trazabilidad histórica en caso de que un bombero ejerza como CI en distintos períodos de la misma emergencia.
  - **Bitácora**: Registra de forma automática la acción formal de transferencia de mando en `ActionEntity`.
- **Acceso**: Roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **Comandante de Incidente activo** de la emergencia.
- **Body (`application/json`)**:
  ```json
  {
    "newCommanderUserId": "d3b07384-d113-494e-9c8e-aa8939b4e12e"
  }
  ```
  *(Nota de flexibilidad frontend: el backend acepta indistintamente `"newCommanderUserId"`, `"commanderUserId"` o `"userId"`).*
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Mando transferido exitosamente.",
    "data": {
      "id": "e4b10738-d113-494e-9c8e-aa8939b4e12a",
      "code": "EMG-001",
      "description": "Incendio estructural en sector industrial",
      "state": "a",
      "user": { ... },
      "attends": [ ... ],
      "form201": [ ... ],
      "initialAssessment": { ... }
    }
  }
  ```
  *(Nota frontend: `data` entrega de inmediato la entidad completa de la emergencia con su nuevo organigrama y relaciones actualizadas, por lo que no es necesario realizar una petición `GET` adicional).*

---

### 3.5 Evaluación Inicial de Incidente (`/api/emergency/:id/assessment`)

#### `GET /api/emergency/:id/assessment`
- **Descripción**: Obtiene la Evaluación Inicial preliminar registrada para la emergencia especificada. Si la emergencia no cuenta con evaluación inicial guardada aún, responde con `404 Not Found`.
- **Acceso**: Autenticado (`basic` o superior).
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "data": {
      "id": "ia-uuid",
      "hazardAssessment": "Riesgo de colapso de estructura y propagación a bodegas colindantes.",
      "characterization": "Estructural / Químico",
      "specialConsiderations": "Presencia de cilindros de gas licuado en sector norte.",
      "initialObjectives": "Contención perimetral y evacuación de 100m a la redonda.",
      "createdAt": "2026-08-19T14:35:00.000Z"
    }
  }
  ```

#### `POST /api/emergency/:id/assessment`
- **Descripción**: Registra la evaluación preliminar de riesgos, magnitud y condiciones del incidente. Solo puede registrarse una evaluación inicial por emergencia.
- **Acceso**: Exclusivo para roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **Comandante de Incidente activo** de esa emergencia (elevación táctica).
- **Body**:
  ```json
  {
    "hazardAssessment": "Riesgo de colapso de estructura y propagación a bodegas colindantes.",
    "characterization": "Estructural / Químico",
    "specialConsiderations": "Presencia de cilindros de gas licuado en sector norte.",
    "initialObjectives": "Contención perimetral y evacuación de 100m a la redonda.",
    "clientGeneratedId": "uuid-offline-opcional"
  }
  ```

#### `PATCH /api/emergency/:id/assessment`
- **Descripción**: Actualiza los datos de la evaluación inicial (mientras la emergencia se encuentre en estado editable `p` o `a`).
- **Acceso**: Roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **Comandante de Incidente activo** de esa emergencia.

---

### 3.6 Personal Asignado a Emergencia (`/api/attend`)

#### `POST /api/attend`
- **Descripción**: Asigna un usuario a una emergencia con un cargo SCI. Si no se indica cargo, se asigna `Equipo de Ataque` (`EQ-ATK`) por defecto.
  - **Autorización por Elevación Táctica y Potestad del Creador**: Permite convocar personal a usuarios con rol global ≥ `manager`, al **creador originador de la emergencia** (independiente de su rol global), o al **Comandante de Incidente activo**.
  - **Protección de CI**: No permite asignar un cargo de `incident_commander` si ya existe otro CI activo. Para asignar o relevar al comandante, deben usarse los endpoints específicos `assign-commander` o `transfer-command`.
- **Acceso**: Roles globales ≥ `manager`, **creador** de la emergencia, o **Comandante de Incidente activo**.
- **Body**:
  ```json
  {
    "user": "uuid-usuario",
    "emergency": "uuid-emergencia",
    "charge": "uuid-cargo-sci",
    "is_active": true
  }
  ```

#### `GET /api/attend/emergency/:emergencyId`
- **Descripción**: Lista todo el personal asignado a la emergencia con sus cargos SCI, datos de usuario y estados de vigencia. Excluye asignaciones eliminadas.
- **Acceso**: Autenticado (`basic` o superior).

#### `PATCH /api/attend/:id`
- **Descripción**: Modifica el cargo o estado de asignación de un miembro en la emergencia.
  - **Protección de CI Activo**: Si la asignación corresponde al Comandante de Incidente activo, este endpoint rechaza la modificación (`400 Bad Request`). Los cambios de mando deben realizarse mediante `assign-commander` o `transfer-command`.
- **Acceso**: Roles globales ≥ `manager`, **creador** de la emergencia, o **Comandante de Incidente activo**.
- **Body**:
  ```json
  {
    "chargeId": "uuid-nuevo-cargo"
  }
  ```

#### `DELETE /api/attend/:id`
- **Descripción**: Desvincula o desmoviliza lógicamente a un miembro de la emergencia (`isDeleted = true`).
  - **Protección de CI Activo**: Si la asignación corresponde al Comandante de Incidente activo, este endpoint rechaza la eliminación (`400 Bad Request`). No se puede dejar acéfala la comandancia del incidente mediante eliminación ordinaria.
- **Acceso**: Roles globales ≥ `manager`, **creador** de la emergencia, o **Comandante de Incidente activo**.

---

### 3.7 Formulario 201 — Resumen del Incidente (`/api/form201`)

#### `POST /api/emergency/:emergencyId/form201`
- **Descripción**: Crea el Formulario 201 para la emergencia. Genera código correlativo `F201-XXX`, captura un snapshot del organigrama SCI activo (`attends`) y bloquea la creación de otro F201 si ya existe uno activo sin finalizar.
- **Acceso**: Roles globales ≥ `manager` (`manager`, `admin`, `suadmin`) o el **Comandante de Incidente activo** de la emergencia (elevación táctica).
- **Body**:
  ```json
  {
    "incidentName": "Incendio Sector Industrial Quilicura",
    "situationSummary": "Fuego controlado en 70%. Labores de remoción.",
    "initialObjectives": "Extinción total de puntos calientes.",
    "summaryActions": "Despliegue de 3 líneas de ataque y ventilación forzada.",
    "safetyMessage": "Uso obligatorio de ERA completo en todo momento.",
    "clientGeneratedId": "uuid-offline-opcional"
  }
  ```

#### `GET /api/emergency/:emergencyId/form201`
- **Descripción**: Obtiene los Formularios 201 de la emergencia (excluyendo eliminados).
- **Acceso**: Autenticado.

#### `PATCH /api/form201/:id`
- **Descripción**: Actualiza el contenido del Formulario 201 (solo si no está finalizado ni la emergencia cerrada).
- **Acceso**: Roles globales ≥ `manager` o el **Comandante de Incidente activo** de la emergencia.

#### `PATCH /api/form201/:id/finalize`
- **Descripción**: Finaliza el Formulario 201 de forma inmutable (`isFinalized = true`) y registra la acción en la bitácora (`Action`).
- **Acceso**: Roles globales ≥ `manager` o el **Comandante de Incidente activo** de la emergencia.

#### `DELETE /api/form201/:id`
- **Descripción**: Eliminación lógica (soft delete) del Formulario 201 (`isDeleted = true`). No se realiza borrado físico.
- **Acceso**: Exclusivo para `admin`, `suadmin`, o el **Comandante de Incidente activo** de la emergencia.

---

### 3.8 Formulario 207 — Registro de Víctimas (`/api/form207`)

#### `POST /api/emergency/:emergencyId/form207`
- **Descripción**: Crea una nueva planilla de Formulario 207 con código correlativo `F207-XXX` mediante incremento atómico seguro.
- **Acceso**: Comandante de Incidente, Líder de Unidad Médica, `manager` o `admin`.
- **Body**:
  ```json
  {
    "place_of_registration": "Puesto Médico de Avanzada (PMA) - Sector Sur",
    "attendant": "Dra. María Morales",
    "date": "2026-08-19T15:00:00Z",
    "clientGeneratedId": "uuid-offline-opcional"
  }
  ```

#### `GET /api/emergency/:emergencyId/form207`
- **Descripción**: Lista los Formularios 207 asociados a la emergencia.
- **Acceso**: Autenticado. Un `basic` que **no participó** en la emergencia recibe `403` (privacidad de pacientes).

#### `GET /api/form207/:id`
- **Descripción**: Detalle de una planilla F207 (incluye `emergency` y `user` creador).
- **Acceso**: Autenticado. Un `basic` que no participó en la emergencia recibe `403`.

#### `PATCH /api/form207/:id/finalize`
- **Descripción**: Cierra y finaliza la planilla del F207 de forma inmutable.
- **Acceso**: Comandante de Incidente, Líder de Unidad Médica o `admin`/`manager`.

> **Validación de acceso (crear y finalizar)**: rol `manager`+ o asignación activa (`attend`) con cargo `incident_commander` o `medical_unit_leader` en esa emergencia. En otro caso → `403 Forbidden`.

---

### 3.9 Gestión de Víctimas y Triage (`/api/victim` y `/api/registration`)

#### `POST /api/victim`
- **Descripción**: Registra los datos de filiación base de una víctima.
- **Acceso**: Todo personal asignado a la emergencia (`basic` o superior).
- **Body**:
  ```json
  {
    "identifier": "NN-003",
    "ageEstimated": 42,
    "gender": "Femenino",
    "cellphone": "+56987654321",
    "referenceCellphone": "+56911223344",
    "clientGeneratedId": "uuid-offline-opcional"
  }
  ```

#### `GET /api/victim/:id`
- **Descripción**: Consulta de los datos básicos de la víctima.
- **Acceso**: Autenticado. Un `basic` solo la ve si participó en la emergencia de su último registro de triage (`403` en otro caso).

#### `PATCH /api/victim/:id`
- **Descripción**: Corrección de los datos básicos de la víctima.
- **Acceso**: Encargado del ACV (`casualty_area_manager`), Líder de la Unidad Médica, Comandante del Incidente o rol `manager`+, en la emergencia del último registro de la víctima y con la emergencia abierta. Una víctima sin registros todavía solo la corrige un `manager`+.

#### `POST /api/form207/:form207Id/registration`
- **Descripción**: Registra un evento de clasificación de triage (START/SALT) para una víctima dentro de un F207 activo. Log inmutable (`append-only`). Una re-evaluación de una víctima existente es un nuevo registro con el mismo `victimId`.
- **Acceso**: Encargado del ACV (`casualty_area_manager`), Líder de la Unidad Médica (`medical_unit_leader`), Comandante del Incidente o rol `manager`+. Estar asignado con otro cargo **no alcanza** (`403`).
- **Body**:
  ```json
  {
    "victimId": "uuid-victima",
    "classification": "rojo",
    "transferredBy": "Ambulancia SAMU Móvil 12",
    "cellphoneTransferManager": "+56955443322",
    "notes": "Politraumatismo severo, ventilación asistida.",
    "clientGeneratedId": "uuid-offline-opcional"
  }
  ```

#### `GET /api/form207/:form207Id/registration`
- **Acceso**: Autenticado. Un `basic` que no participó en la emergencia recibe `403`. Lo mismo aplica a `GET /api/victim/:victimId/registration`, que exige acceso a todas las emergencias del historial.
- **Descripción**: Lista todos los registros de triage de la planilla F207 (con `victim` y `user`), en orden cronológico ascendente. Incluye re-evaluaciones: para obtener el estado actual de cada víctima, quedarse con el registro más reciente por `victim.id`.

#### `GET /api/emergency/:emergencyId/triage-summary`
- **Descripción**: Conteo de víctimas de la emergencia según su clasificación de triage **más reciente** (una víctima re-evaluada de rojo a amarillo cuenta solo como amarillo). Excluye F207 y víctimas eliminados.
- **Acceso**: Autenticado.
- **Response (200)**:
  ```json
  { "total": 7, "rojo": 2, "amarillo": 0, "verde": 5, "negro": 0 }
  ```

#### `GET /api/victim/:victimId/registration`
- **Descripción**: Obtiene la trazabilidad y evolución histórica de triage de una víctima a lo largo del tiempo.

---

### 3.10 Equipamiento e Inventario (`/api/equipment`)

#### `POST /api/equipment`
- **Descripción**: Da de alta un nuevo equipo o recurso en el inventario.
- **Acceso**: `manager`, `admin`, `suadmin` (`403` para el resto).
- **Body**:
  ```json
  {
    "name": "Motosierra Stihl MS 382",
    "description": "Equipo de corte para labores de rescate",
    "totalQuantity": 5,
    "availableQuantity": 5
  }
  ```
- `availableQuantity` no puede superar `totalQuantity` (`400`).

#### `GET /api/equipment` | `GET /api/equipment/:id`
- **Descripción**: Consulta de inventario y stock disponible, ordenado por nombre. Sin `limit` devuelve el catálogo completo.
- **Acceso**: Autenticado.

#### `PATCH /api/equipment/:id`
- **Descripción**: Actualiza nombre, descripción o `totalQuantity`.
- **Acceso**: `manager`, `admin`, `suadmin`.
- **Integridad de stock**: `availableQuantity` se ignora si se envía (lo administran el despacho y la devolución). Si cambia `totalQuantity`, el disponible se ajusta por la diferencia; un total menor a las unidades despachadas → `400`.

#### `DELETE /api/equipment/:id`
- **Acceso**: `manager`, `admin`, `suadmin`. Soft delete.

---

### 3.11 Recursos Despachados a Incidentes (`/api/resource`)

#### `POST /api/resource`
- **Descripción**: Asigna y despacha unidades de equipamiento a una emergencia, descontando automáticamente del stock disponible.
- **Acceso**: Personal asignado a la emergencia (`attend` activo) o rol `manager`+. En otro caso → `403 Forbidden`.
- **Body**:
  ```json
  {
    "emergencyId": "uuid-emergencia",
    "equipmentId": "uuid-equipo",
    "amount": 2,
    "note": "Equipo de Ataque 1 - Sector Bravo"
  }
  ```
- `note` es opcional. Si `amount` supera `availableQuantity` del equipo → `400`.

#### `PATCH /api/resource/:id/return`
- **Descripción**: Registra la devolución de equipamiento desmovilizado, reincorporando el stock al inventario global.
- **Acceso**: Comandante del Incidente activo de esa emergencia o rol `manager`+ (`403` en otro caso). Se permite aunque la emergencia esté finalizada (desmovilización posterior al cierre).
- **Body**: `{ "amountReturned": 2 }`

#### `PATCH /api/resource/:id` | `DELETE /api/resource/:id`
- **Descripción**: Corregir la nota de un despacho, o **anularlo** si se registró por error. La anulación reincorpora al inventario las unidades pendientes de devolver, hace soft delete y deja constancia en la bitácora.
- **Acceso**: Comandante del Incidente activo o rol `manager`+, con la emergencia abierta (`403` / `400` en otro caso).

#### `GET /api/resource/by-emergency/:emergencyId`
- **Descripción**: Lista los recursos materiales asignados a una emergencia.

---

### 3.12 Bitácora de Eventos Operativos y Notas de Voz (`/api/action`)

#### `POST /api/action`
- **Descripción**: Registra un evento, decisión, novedad o nota de voz (con metadatos de audio) en la bitácora cronológica del incidente.
- **Acceso**: Todo usuario asignado a la emergencia (`basic` o superior).
- **Body**:
  ```json
  {
    "description": "Se completa evacuación del sector norte sin novedades.",
    "date": "2026-08-20",
    "hour": "14:30",
    "emergency": "uuid-emergencia",
    "clientGeneratedId": "uuid-offline-opcional",
    "audio": {
      "path_audio": "data/audios/userId/emergencyId/audio_123.m4a",
      "duration": 14.5,
      "file_name": "audio_123.m4a",
      "mime_type": "audio/m4a",
      "size_bytes": 524288
    }
  }
  ```

#### `POST /api/action/upload-audio/:emergencyId`
- **Descripción**: Sube un archivo de audio grabado desde el móvil y lo almacena localmente en `data/audios/{userId}/{emergencyId}/{filename}`. Registra automáticamente la entrada correspondiente en la bitácora (`ActionEntity`) con su `AudioEntity` vinculado.
- **Acceso**: Todo usuario asignado a la emergencia.
- **Límites**: 25 MB y un archivo por petición. Formatos: `.m4a`, `.aac`, `.mp3`, `.wav`, `.ogg`, `.oga`, `.opus`, `.webm`, `.3gp`, `.amr`, con MIME `audio/*` (o `application/octet-stream`, decide la extensión). Otro formato → `400`; mayor tamaño → `413`; sin archivo → `400`.
- **Form-Data (multipart/form-data)**:
  - `file`: Archivo de audio (m4a, mp3, aac, wav, ogg).
  - `description` (opcional): Descripción o transcripción preliminar (ej. `"Nota de voz de evaluación de sector"`).
  - `duration` (opcional): Duración en segundos (ej. `14.5`).
  - `clientGeneratedId` (opcional): UUID generado en offline por la app móvil.
- **Response (201)**: Retorna la acción creada con el objeto `audio` adjunto.

#### `POST /api/action/:id/audio`
- **Descripción**: Asocia metadatos de audio a una acción ya existente.
- **Acceso**: Autenticado.

#### `GET /api/action/audio/:audioId`
- **Descripción**: Devuelve el archivo binario de una nota de voz (`Content-Type` según `audio.mimeType`). El `audioId` es `action.audio.id`.
- **Acceso**: Autenticado. Como requiere el header `Authorization`, el cliente web debe descargarlo con `HttpClient` (`responseType: 'blob'`) y reproducirlo vía `URL.createObjectURL`, no con un `<audio src>` directo.

> **Validación de acceso en bitácora**: `POST /api/action`, `POST /api/action/upload-audio/:emergencyId`, `PATCH /api/action/:id` y `DELETE /api/action/:id` exigen asignación activa en la emergencia o rol `manager`+ (`403` en otro caso). Si la subida de audio se rechaza, el archivo se elimina del disco.

#### `GET /api/action/emergency/:emergencyId`
- **Descripción**: Obtiene la línea de tiempo completa de acciones y eventos registrados en el incidente (incluyendo sus notas de voz y estados de procesamiento NLP).
- **Acceso**: Autenticado (`basic` o superior).

---

### 3.13 Notificaciones en Tiempo Real y Push (`/api/notification`)

#### `GET /api/notification`
- **Descripción**: Lista las notificaciones dirigidas al usuario autenticado ordenadas cronológicamente.
- **Acceso**: Autenticado.

#### `PATCH /api/notification/:id/read`
- **Descripción**: Marca una notificación como leída (valida pertenencia al usuario).
- **Acceso**: Autenticado.

#### `POST /api/notification/device-token`
- **Descripción**: Registra o actualiza el FCM Device Registration Token del dispositivo móvil para recibir notificaciones Push en segundo plano / pantalla apagada.
- **Acceso**: Autenticado.
- **Body**:
  ```json
  {
    "token": "fcm_device_token_string_generado_por_firebase",
    "deviceOs": "android"
  }
  ```

#### `DELETE /api/notification/device-token/:token`
- **Descripción**: Desvincula un token FCM cuando el usuario cierra sesión en el dispositivo móvil.
- **Acceso**: Autenticado.

#### **Canal WebSocket (`/notifications`)**
- **Namespace**: `/notifications`
- **Autenticación**: Token JWT provisto en el handshake (`auth: { token: '...' }`).
- **Salas Automáticas**:
  - `user_{userId}`: Notificaciones personales directas.
  - `emergency_{emergencyId}`: Al emitir `join_emergency` con el `emergencyId` como payload. Salir con `leave_emergency`.
- **Eventos Emitidos por el Servidor**:
  - `'notification'`: Payload `{ id, type, title, message, isRead, createdAt }`.
  - `'emergency_notification'`: Novedades globales del incidente.
- **Eventos operativos en tiempo real (invalidación)**: se emiten **después del commit** de la transacción. No traen la entidad, solo qué cambió; el cliente debe volver a consultar el recurso por HTTP.
  - Payload común: `{ emergencyId, entity, entityId?, operation: 'insert' | 'update' | 'delete', at }`.

  | Evento | `entity` | Destino | Cuándo | Refrescar |
  |:---|:---|:---|:---|:---|
  | `new_action` | `action` | sala de la emergencia | Toda entrada de bitácora (manual, audio, y las automáticas de cambios de estado, F201/F207, recursos, mando) | `GET /api/action/emergency/:id` |
  | `triage_update` | `registration` | sala | Nuevo registro de triage | registros del F207 + `triage-summary` |
  | `form207_update` | `form207` | sala | Creación o finalización de planilla | `GET /api/emergency/:id/form207` |
  | `form201_update` | `form201` | sala | Crear, editar, finalizar, eliminar | `GET /api/emergency/:id/form201` |
  | `resource_update` | `resource` | sala | Despacho, devolución, edición, baja | `GET /api/resource/by-emergency/:id` |
  | `personnel_update` | `attend` | sala | Asignación, cambio de cargo, baja, mando de CI | `GET /api/attend/emergency/:id` |
  | `emergency_update` | `emergency` | **todos los clientes** | Creación, edición, cambio de estado, baja | detalle y listados de emergencias |

---

### 3.14 Sincronización por Lotes Offline (`/api/sync/batch`)

#### `POST /api/sync/batch`
- **Descripción**: Procesa la cola de operaciones acumuladas durante la pérdida de conectividad móvil. Las procesa en orden cronológico, ejecuta comprobación de idempotencia vía `client_generated_id` y emite alertas de conflicto si la emergencia fue cerrada mientras el cliente estaba offline.
- **Acceso**: Autenticado. **Cada operación pasa por las mismas validaciones tácticas que su endpoint HTTP** (rol y cargo del usuario): una operación no permitida vuelve con un estado distinto de `success` en `results`, sin cortar el resto del lote.
- **Body**:
  ```json
  {
    "operations": [
      {
        "entity": "victim",
        "action": "create",
        "clientGeneratedId": "01b9bbf4-41a6-4820-abd4-9df61a2d6356",
        "payload": {
          "identifier": "NN-004",
          "ageEstimated": 28,
          "gender": "Masculino"
        }
      },
      {
        "entity": "registration",
        "action": "create",
        "clientGeneratedId": "02b9bbf4-41a6-4820-abd4-9df61a2d6357",
        "emergencyId": "uuid-emergencia",
        "payload": {
          "form207Id": "uuid-form207",
          "victimId": "uuid-victima",
          "classification": "amarillo"
        }
      }
    ]
  }
  ```
- **Response (200)**:
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Sincronización por lote procesada.",
    "data": {
      "results": [
        {
          "clientGeneratedId": "01b9bbf4-41a6-4820-abd4-9df61a2d6356",
          "entity": "victim",
          "action": "create",
          "status": "success",
          "serverId": "uuid-db-victima"
        },
        {
          "clientGeneratedId": "02b9bbf4-41a6-4820-abd4-9df61a2d6357",
          "entity": "registration",
          "action": "create",
          "status": "conflict",
          "error": "SYNC_CONFLICT_EMERGENCY_CLOSED"
        }
      ]
    }
  }
  ```

---

### 3.15 Seeder Inicial (`/api/seed`)

#### `GET /api/seed/all`
- **Descripción**: Ejecuta el seeder maestro (creación del Super Admin desde variables de entorno y carga/actualización de los 35 cargos estándar del organigrama SCI con sus pesos y abreviaturas).
- **Acceso**: Solo en entornos no productivos (`APP_PROD=false`).

#### `GET /api/seed/charges`
- **Descripción**: Carga/actualiza exclusivamente los cargos del SCI.

---

### 3.16 Imágenes de la Emergencia (fase 8)

Fotos que sube el personal durante la emergencia; el **CI** elige cuáles quedan **oficialmente**
registradas. Las no oficiales se borran a los N días de finalizar o cancelar (decisiones 41 a 43).

**Procesamiento al subir (T8.2):** el peso del archivo no limita. El servidor reconoce el formato
por su firma (nunca por la extensión ni el MIME), decodifica, aplica la orientación EXIF y vuelve
a codificar **desde los píxeles** a WebP (lado mayor 2560 px, ajustable por el suadmin) con una
miniatura de 480 px. No sobrevive nada del archivo original: ni metadatos ni contenido incrustado.
La fecha de captura y el GPS se guardan aparte, en columnas.

| Se acepta | Se rechaza (400, mensaje en castellano) |
|:---|:---|
| JPEG, PNG, WebP, HEIC/HEIF, AVIF, TIFF, GIF (primer cuadro) | RAW (`.CR2`, `.CR3`, `.NEF`, `.DNG`, `.RAF`, `.RW2`): «expórtala a JPEG» |
| | SVG, HTML, PHP, PDF u otro archivo con extensión de imagen |
| | Imagen dañada o incompleta; más de 120 MP; menos de 64 × 64 px |

Las imágenes **no** entran al lote `/api/sync/batch` (son binarias): el móvil las sube con
`POST /api/emergency/:id/images` y `clientGeneratedId` para reintentar sin duplicar.

#### `POST /api/emergency/:id/images`
- **Descripción**: Sube una imagen. Responde `201` con la imagen ya procesada (`EmergencyImageView`).
- **Acceso**: personal **asignado activo** o rol ≥ `manager`, con la emergencia **pendiente o activa**. Cuenta para el máximo de subidas (por defecto 50).
- **Body** (`multipart/form-data`): `file` (obligatorio), `caption` (opcional, máx. 300), `clientGeneratedId` (UUID opcional: un reintento devuelve la imagen ya creada).
- **Errores**: `400` formato o archivo inválido, máximo alcanzado («Se alcanzó el máximo de N imágenes para esta emergencia.») o emergencia cerrada; `403` no asignado.

#### `GET /api/emergency/:id/images`
- **Descripción**: Imágenes vigentes (de la más vieja a la más nueva), contadores (`uploadedCount`, `officialCount`), límites vigentes (`uploadLimit`, `officialLimit`, `purgeAt`) y permisos de quien consulta (`canUpload`, `canMarkOfficial`, `canChangeLimits`, `selectionClosed`). Cada imagen trae `canEdit` y `canDelete`.
- **Acceso**: quien participó en la emergencia (asignación activa o liberada) o rol ≥ `manager`.

#### `PUT /api/emergency/:id/images/official`
- **Descripción**: Reemplaza la selección de oficiales con la lista enviada (`[]` desmarca todas). Deja una entrada en la bitácora («Imágenes oficiales: 2 (antes 0)»). Responde la lista completa.
- **Acceso**: **solo el CI vigente**, sin el atajo de manager+ (decisión 41). Tras un traspaso, el nuevo CI cambia lo que marcó el anterior. Con la emergencia cerrada se puede cambiar hasta `purgeAt`.
- **Body**: `{ "imageIds": ["uuid", "..."] }` (máx. 100).
- **Errores**: `400` supera el máximo de oficiales (por defecto 10); `403` no es el CI vigente; `409` «Las imágenes no oficiales ya se borraron; la selección quedó cerrada.»

#### `PATCH /api/emergency/:id/images/limits`
- **Descripción**: Límites propios de esta emergencia. `null` vuelve a los del sistema.
- **Acceso**: solo `suadmin`.
- **Body**: `{ "uploadLimit": 1..500 | null, "officialLimit": 1..100 | null }`.

#### `GET /api/emergency-image/:id/file` | `GET /api/emergency-image/:id/thumb`
- **Descripción**: La imagen o su miniatura, en `image/webp`, con `Cache-Control: private`. No hay URL pública: siempre con sesión.
- **Acceso**: como `GET /api/emergency/:id/images`. `404` si la imagen se borró.

#### `PATCH /api/emergency-image/:id`
- **Descripción**: Cambia la descripción. `{ "caption": "texto" | null }`.
- **Acceso**: quien la subió o el CI vigente.

#### `DELETE /api/emergency-image/:id`
- **Descripción**: Borra la imagen (borrado lógico, `deleted_reason = 'user'`; el archivo se elimina).
- **Acceso**: quien la subió o el CI vigente, con la emergencia **abierta**.

#### `POST /api/emergency-images/purge-expired`
- **Descripción**: Corre ahora el borrado de las no oficiales cuyo plazo venció (también corre solo, todos los días a las 03:00 de Bolivia). Responde `{ emergencies, images }`.
- **Acceso**: solo `suadmin`.

#### `PUT /api/form201/:id/croquis/from-image/:imageId`
- **Descripción**: Usa una foto de la galería como croquis del 201. Se **copia** (no se referencia): el croquis sigue aunque luego se borre la foto.
- **Acceso**: el mismo que para subir un croquis al 201.

#### `GET /api/form201/:id/official-images`
- **Descripción**: Las imágenes oficiales subidas durante el periodo de mando de ese 201, para el anexo de su hoja impresa.
- **Acceso**: quien participó o rol ≥ `manager`.

#### `GET /api/system-settings` | `PATCH /api/system-settings`
- **Descripción**: Parámetros del sistema. Hoy, solo los de imágenes.
- **Acceso**: solo `suadmin`.
- **Body** (`PATCH`, todos opcionales):
  ```json
  { "images": { "uploadLimitPerEmergency": 50, "officialLimitPerEmergency": 10, "purgeAfterDays": 15, "maxLongSidePx": 2560 } }
  ```
  Rangos: subidas 1–500, oficiales 1–100 (no más que las subidas), días 1–365, lado mayor 1024–6000 px.

### 3.17 Informe de la Emergencia (`/api/emergency/:id/report`)

#### `GET /api/emergency/:id/report`
- **Descripción**: Toda la emergencia en una respuesta, para la hoja imprimible del informe (T8.8): identificación, tiempos, línea de estados, evaluación inicial, mando, personal (mismo cálculo que la casilla 14 del 201), planificación de cada 201, víctimas (triage vigente), recursos, bitácora opcional e imágenes oficiales. `isDraft: true` con la emergencia abierta.
- **Acceso**: quien fue **CI** en algún mando (asignación con cargo de CI, activa o liberada) o rol ≥ `manager`. El resto, `403`.
- **Query**: `log=none|all|manual` (por defecto `none`; `manual` excluye las entradas del sistema), `patients=true` (detalle por paciente: exige permiso de pacientes, si no `403`), `images=false` (omite las imágenes).

---

## 4. Auditoría de Flujos de Punta a Punta (End-to-End)

| Flujo Funcional | Componentes Involucrados | Estado en Backend | Observaciones de Integración Frontend |
|:---|:---|:---:|:---|
| **1. Autenticación y Control de Sesión** | `AuthController`, `UserService`, `JwtService` | ✅ 100% Operativo | Soporta rotación de Refresh Tokens y validación de vigencia. |
| **2. Alta de Emergencia y Mando Inicial** | `EmergencyController`, `AttendService` | ✅ 100% Operativo | El creador queda asociado al incidente y retiene privilegios de asignación. |
| **3. Ciclo de Vida del Formulario 201** | `Form201Controller`, `Form201Service`, `ActionService` | ✅ 100% Operativo | Valida unicidad de formulario activo, snapshot de personal y registro en bitácora al finalizar. |
| **4. Planilla 207 y Triage de Víctimas** | `Form207Controller`, `RegistrationController`, `VictimController` | ✅ 100% Operativo | Correlativo atómico `F207-XXX`, inmutabilidad de logs de triage y consulta de historial por víctima. |
| **5. Despacho y Devolución de Recursos** | `ResourceController`, `EquipmentService` | ✅ 100% Operativo | Afectación y reincorporación automática del stock disponible. |
| **6. Notificaciones en Tiempo Real y Push** | `NotificationGateway`, `NotificationService`, Firebase FCM | ✅ 100% Operativo | Soporte simultáneo para WebSockets y Push FCM para apps móviles en segundo plano. |
| **7. Sincronización Offline y Resolución de Conflictos** | `SyncController`, `SyncService` | ✅ 100% Operativo | Procesamiento secuencial por lote con manejo individual de errores y detección de `SYNC_CONFLICT_EMERGENCY_CLOSED`. |

---

## 5. Exclusiones de Alcance (Diferidos para Fase 3)

De acuerdo a la planificación técnica, los siguientes módulos **no forman parte de esta entrega** y se documentan para su posterior desarrollo:
1. **Procesamiento de Lenguaje Natural (PLN / NLP)**: Transcripción por voz a texto de novedades radiales y extracción automática de datos para bitácoras.
2. **Analítica Predictiva y Modelado Forestal**: Modelos matemáticos de propagación de incendios forestales y consumo predictivo de recursos hídricos.
