# Aula virtual 3.3 - Monitoreo remoto de entornos virtuales en tiempo real

Laboratorio universitario de realidad virtual para clasificar figuras geométricas mediante seguimiento de manos y simulación de cuerpos rígidos. La persona toma cada figura con un gesto de pinza, la mueve y la suelta en el recipiente de su categoría. La gravedad, las colisiones y la fricción determinan cómo cae y se acomoda.

**Autor:** Axel Llanderal Arteaga  
**Tipo de aplicación:** sitio web estático con una experiencia `immersive-vr`

**Proyecto de continuidad:** amplía la práctica 3.1 de interacción virtual.

## ¿Para qué sirve?

La práctica permite explorar conceptos de interacción espacial y física 3D en una actividad concreta. El alumno reconoce cuatro clases de cuerpos, los manipula con las manos y observa la diferencia entre soltar una figura dentro de su recipiente correcto, colocarla en uno equivocado o dejarla caer fuera.

El reto tiene **20 figuras**: cinco cubos, cinco esferas, cinco pirámides cuadradas y cinco prismas hexagonales. Se distribuyen en **cuatro mesas en arco frente al punto inicial**, dos a cada lado, con cinco piezas cada una. Los cuatro recipientes quedan detrás del usuario para que pueda girarse y depositarlas. El panel tridimensional muestra progreso, tiempo, intentos, errores, precisión y avance por categoría.

El entorno arquitectónico usa el modelo personal `assets/models/Salon.glb`, exportado desde SketchUp y conservado a su escala métrica original de aproximadamente **7.5 × 8.6 × 3.2 m**. `assets/models/Salon.skp` se mantiene como fuente editable. Las mesas, recipientes y figuras interactivas siguen siendo objetos de Three.js/cannon-es y se colocan en el espacio libre del salón. El escenario es opaco y virtual: no usa cámara, passthrough ni realidad aumentada o mixta. Este tamaño virtual no modifica el límite Guardian del visor; el área segura física se configura en Meta Quest.


## Cómo se usa

1. Abre la página en Meta Quest Browser y entra a VR. El navegador debe permitir `immersive-vr` y seguimiento de manos.
2. Muestra una o ambas manos. El panel del laboratorio indica si fueron detectadas.
3. Haz pinza sobre **COMENZAR** en el panel 3D. El aula crea un intento en la API y solo comienza cuando recibe la confirmación. Una respuesta de inicio perdida puede dejar un intento abierto en el servidor; el aula no repite automáticamente esa solicitud.
4. Apunta con el rayo de una mano, mantén la pinza para tomar una figura, llévala al recipiente de su categoría y suéltala.
5. Espera a que la pieza quede estable. El aula envía una clasificación con UUID; el score cambia solo después de la respuesta confirmada por el servidor. Un error confirmado se cuenta una vez y la pieza se puede recuperar y volver a intentar.
6. **REINICIAR** vuelve a distribuir las piezas. Si hay eventos pendientes, primero los reintenta y no restablece la escena mientras sigan sin confirmación; cuando se hayan vaciado, pulsa **REINICIAR** otra vez para cancelar el intento activo y redistribuir. No se crea una partida nueva automáticamente.
7. Si sales de VR, se pausa el cronómetro local, pero el tiempo de RDS sigue transcurriendo desde que se creó el intento. Al reanudar, el aula consulta el dashboard REST y ajusta el reloj local; cada evento confirmado y el resultado final también lo resincronizan. El SQL no tiene operaciones de pausa/reanudación, así que la duración persistida incluye las pausas.

La figura no se teletransporta al recipiente. Al soltarla vuelve a ser un cuerpo dinámico, continúa sometida a gravedad y puede rebotar o chocar con otras superficies. Las piezas correctamente clasificadas quedan bloqueadas y se cuentan una sola vez.

## Qué se necesita

### Para consultar la portada y la vista previa

- Una computadora con navegador moderno.
- Conexión a Internet para cargar las bibliotecas fijadas en CDN.
- Visual Studio Code y la extensión Live Server para servir los archivos localmente por HTTP.

No se necesita Node.js, npm, un proceso de compilación ni un servidor propio.

### Para la experiencia inmersiva

- Meta Quest 3 con Meta Quest Browser.
- Una URL servida por HTTPS, como la publicación de GitHub Pages.
- Seguimiento de manos activado en el visor y autorización para iniciar VR.

La vista previa de escritorio sirve para observar la escena y la física, pero **no simula el seguimiento real de manos**. El `localhost` de la computadora tampoco es el `localhost` del visor.

## Modelo del salón

`Salon.glb` se carga mediante `GLTFLoader` del mismo paquete Three.js 0.187.0 que usa la aplicación. La URL se resuelve desde el módulo con `new URL('../../assets/models/Salon.glb', import.meta.url)`, por lo que funciona tanto en la raíz local como bajo `/vr-aula/` en GitHub Pages. El GLB incluye el piso, paredes, columnas, pizarrón, puerta y ventanas; sus texturas están embebidas. No contiene mesas de trabajo ni recipientes del reto.

El GLB ya incluye en su matriz de nodo raiz la conversion de ejes desde SketchUp: el piso queda en XZ y las paredes crecen hacia +Y. La escena no le aplica otra rotacion. En tiempo de carga, `THREE.Box3.setFromObject` mide el nodo `piso_piso` despues de `updateMatrixWorld(true)`; su centro X/Z se lleva al origen y su cara superior queda en Y=0. La traslacion medida es aproximadamente (-3.75, 0, 4.3) m, sin escala adicional. Los colisionadores Cannon-es se derivan de los `Box3` transformados del piso y de cada pared. La posicion de escritorio queda cerca del area de actividad; en WebXR `local-floor` proporciona la altura real del visor, sin sumar un offset artificial. La prueba visual en Meta Quest 3 sigue pendiente.

## Tecnologías y carga de dependencias

- HTML5 semántico y CSS3 para la portada.
- Bootstrap **5.3.9**, cargado desde jsDelivr, solo para la página web inicial.
- JavaScript moderno mediante módulos ES.
- Three.js **0.187.0** para la escena WebGL, modelos geométricos, panel 3D y renderizado WebXR.
- cannon-es **0.20.0** para gravedad, cuerpos rígidos y colisiones.
- WebXR Device API para sesiones `immersive-vr` y articulaciones de manos.

Las versiones de Three.js y cannon-es están fijadas en el **import map de `index.html`**, antes del módulo `src/main.js`. El import map le indica al navegador qué URL CDN corresponde a los nombres `three`, `three/addons/` y `cannon-es`. Los módulos propios se importan con rutas relativas. El núcleo y los complementos de Three.js usan el mismo proveedor CDN y la misma versión.

## Arquitectura

La escena conserva su fuente de verdad física para cada pieza; el backend es la fuente de verdad del score persistido. Cada pieza relaciona un ID único, categoría, malla, cuerpo físico, estado, mesa de origen y recipiente asignado. `classificationPending`, `classified` y `counted` impiden duplicar una clasificación estabilizada. La pieza se bloquea como clasificada solo tras una respuesta correcta confirmada por MySQL.

| Archivo o carpeta | Responsabilidad |
|---|---|
| `index.html` | Portada, metadatos, favicon, Bootstrap, import map y avisos de carga/compatibilidad. |
| `assets/css/site.css` | Estilos responsivos y accesibles de la página inicial. |
| `assets/icons/favicon.svg` | Favicon local. |
| `src/main.js` | Crea y conecta los módulos, coordina el ciclo de render y maneja errores y limpieza. |
| `src/scene/labScene.js` | Carga `Salon.glb` con GLTFLoader, crea colisionadores simplificados del salón y genera las mesas, figuras, recipientes, iluminación y distribución aleatoria. |
| `src/physics/physicsWorld.js` | Configura cannon-es, gravedad, materiales, paso fijo y sincronización entre cuerpos y mallas. |
| `src/xr/session.js` | Comprueba la compatibilidad e inicia o termina la sesión `immersive-vr`. |
| `src/xr/handTracking.js` | Obtiene poses de las manos, dibuja su representación y detecta la pinza con histéresis. |
| `src/interaction/interactionController.js` | Raycasting, selección, agarre, movimiento, liberación, asentamiento y clasificación. |
| `src/state/labState.js` | Estado central de piezas, fase, tiempo, puntuación, mensajes y manos. |
| `src/ui/vrPanel.js`, `src/ui/canvasUi.js` | Panel y controles dentro de VR, dibujados como contenido 3D y texturas; no son ventanas HTML superpuestas. |
| `src/audio/feedback.js` | Tonos breves de acierto, error y finalización generados con Web Audio. |
| `src/effects/celebration.js` | Confeti tridimensional al completar el reto. |
| `src/monitoring/config.js` | URL pública del proxy REST y timeout de solicitudes. |
| `src/monitoring/apiClient.js` | Fetch JSON, validación de respuestas y llamadas a los contratos REST existentes. |
| `src/monitoring/classification.js` | Correspondencia estable entre las veinte piezas y los cuatro IDs SQL de contenedor. |
| `src/monitoring/attemptSession.js` | Token solo en memoria, cola FIFO, UUID, reintentos, cancelación y finalización idempotentes. |

La física y el renderizado se actualizan desde el ciclo de animación de Three.js. Las mallas visibles se sincronizan con sus cuerpos de cannon-es después del paso físico. El GLB se carga de forma asíncrona desde una URL relativa al módulo; la vista previa y WebXR usan la misma escena y el inicio queda bloqueado hasta que termina la carga. Si el archivo falta o no puede descargarse, se muestra el error y no se vuelve al salón procedural.

## Decisiones de física y reglas

- Se usa cannon-es con gravedad de **−9.82 m/s²**, paso físico de **1/60 s**, hasta cinco subpasos y un solver de 12 iteraciones.
- Las mesas, el piso, las paredes y los recipientes tienen colisionadores estáticos. Cada recipiente está construido con base y paredes separadas; su boca queda abierta.
- Cubos y esferas usan colisionadores sencillos. Pirámides y prismas usan formas convexas aproximadas para mantener bajo el costo de cálculo.
- Al tomar una pieza, su cuerpo permanece dinámico y un resorte amortiguado la guía hacia una pose de mano suavizada, aplicado en cada paso físico. No se teletransporta ni se desconecta del mundo físico; la gravedad y las colisiones con mesas y recipientes siguen activas durante el agarre. Al soltarla, el motor deja de actuar y la pieza continúa con gravedad y colisiones.
- Un objeto se valida después de quedar suficientemente quieto. La categoría debe coincidir con el recipiente asignado y el objeto debe estar dentro de su zona útil. No se cuenta solo por tocar el recipiente.
- Una clasificación correcta suma una unidad y bloquea la pieza después de confirmación del servidor. Un recipiente equivocado produce feedback físico inmediato, pero suma un error solo al confirmarse por API; después la figura puede recuperarse y probarse otra vez.
- Una pieza fuera de los recipientes no se pierde: el marcador de recuperación ayuda a localizarla y volver a tomarla.
- La precisión se calcula como `aciertos / intentos confirmados × 100`. El tiempo de cada categoría usa el quinto acierto confirmado por el servidor. Al salir de VR se pausa solo la visualización local; el tiempo persistido sigue avanzando.

Estas decisiones priorizan una interacción estable en un visor autónomo. Los colisionadores de las formas complejas son aproximaciones; los lanzamientos muy rápidos y las pilas de piezas pueden comportarse distinto de un objeto físico real.

## Ejecutar localmente

1. Abre esta carpeta en Visual Studio Code.
2. Inicia `index.html` con Live Server.
3. Ejecuta la suite local con `npm.cmd test` (Node.js integrado, sin dependencias externas).
4. Consulta la portada y la vista previa. Las llamadas REST de escritura están sujetas al CORS del backend, que autoriza el origen publicado de GitHub Pages; Live Server usa otro origen y puede recibir un error CORS. Las pruebas automatizadas simulan Fetch y no escriben en AWS/RDS.
5. Si hay un problema de carga, revisa **Console** y **Network** en las herramientas del navegador: errores de CDN, import map, rutas y CORS aparecen ahí.

Para usar VR, abre la URL HTTPS publicada directamente en Meta Quest Browser y comienza la sesión mediante el botón de la página. La sesión necesita la acción explícita del usuario y seguimiento de manos disponible.

## Publicar en GitHub Pages

1. Publica los archivos del proyecto en la rama `main` del repositorio.
2. En GitHub abre **Settings → Pages**.
3. En **Build and deployment**, elige **Deploy from a branch**, rama `main` y carpeta `/(root)`.
4. Abre la URL HTTPS que proporciona GitHub Pages. Los recursos locales usan rutas relativas para funcionar aunque el sitio esté bajo `/nombre-del-repositorio/`.
5. Si una página no carga, revisa que el import map esté en `index.html`, que las rutas conserven `./` y que los CDN estén accesibles.

Repositorio del proyecto: <https://github.com/LlanderalArteaga/Interaccion_virtual>

Página publicada: <https://llanderalarteaga.github.io/Interaccion_virtual/>

La portada comprueba en tiempo de ejecución si el navegador ofrece `immersive-vr` y muestra un mensaje cuando la capacidad no está disponible. Durante la carga indica el progreso del GLB; si la ruta falla, presenta un mensaje visible con la ubicación esperada del modelo, sin sustituirlo por la escena anterior. Esa comprobación no garantiza por sí sola que el seguimiento de manos esté activo: debe estar habilitado en Quest.

## Ajustar el contenido

Las categorías están definidas en `CATEGORY_SPECS` dentro de `src/scene/labScene.js`. Allí se especifican ID, nombre, color, geometría visible, colisionador y dimensiones aproximadas. Cambiar o añadir categorías también requiere mantener los mismos IDs en la creación de recipientes, el estado y el panel (`src/state/labState.js`, `createBins` en `src/scene/labScene.js` y `src/ui/canvasUi.js`).

El número de piezas por categoría se define en el bucle de creación de piezas. Las cuatro mesas están en `STATIONS` y sus cinco posiciones iniciales en `OBJECT_SLOTS`. Las dimensiones de las cajas se configuran en `createBins`. Ajustar una forma o recipiente puede requerir cambiar sus tolerancias de detección en `src/interaction/interactionController.js`.

## Créditos y licencias

**Desarrollador y autor:** Axel Llanderal Arteaga.

El salón arquitectónico fue diseñado por el autor en SketchUp y está incluido como `assets/models/Salon.skp` (fuente editable) y `assets/models/Salon.glb` (modelo de ejecución, con texturas embebidas). Las figuras, mesas, recipientes, panel, marcador de recuperación y confeti se generan en el código del proyecto. Los sonidos se sintetizan localmente con Web Audio. No se recopilan datos personales.

- Three.js — licencia MIT: <https://github.com/mrdoob/three.js>
- cannon-es — licencia MIT: <https://github.com/pmndrs/cannon-es>
- Bootstrap — licencia MIT: <https://github.com/twbs/bootstrap>
- Ejemplo de referencia para interacción WebXR: <https://threejs.org/examples/?q=vr#webxr_vr_handinput_pointerdrag>
- Documentación de seguimiento de manos WebXR de Meta: <https://developers.meta.com/vr/documentation/web/webxr-hands/>
- Documentación de cannon-es: <https://pmndrs.github.io/cannon-es/>

## Alcance y limitaciones

La aplicación sigue siendo estática y no incluye credenciales de MySQL. La API requiere conexión para comenzar y confirmar resultados. La cola y el token viven en memoria: si se cierra o recarga la pestaña inesperadamente, el navegador no puede garantizar el envío de eventos pendientes ni cancelar el intento. No se usa `beforeunload` para enviar operaciones no confiables. El backend no tiene endpoint para pausar; por ello la duración guardada por RDS avanza durante pausas de VR y desconexiones. La vista previa de escritorio no sustituye una sesión inmersiva ni permite afirmar que el seguimiento funciona en el visor.

## Pruebas automatizadas de la integración

Con Node.js 24 o compatible, desde esta carpeta ejecuta:

```powershell
npm.cmd test
```

Las pruebas mockean Fetch para validar contratos, doble inicio, clasificación, UUID, reintentos, orden de cola, aislamiento entre intentos, cancelación y finalización. También revisan que se mantengan los parámetros de reposo, gravedad, paso físico, categorías y distribución. No realizan solicitudes de escritura contra el backend ni RDS.

## Publicación y prueba manual posterior

1. Revisa `git status --short --branch` y ejecuta `npm.cmd test` en `practica-3-3`.
2. Inspecciona el diff; conserva el repositorio existente y no agregues `.env`, tokens ni archivos de infraestructura.
3. Cuando autorices la publicación, desde `vr-aula` agrega solo estos archivos y crea el commit:

   ```powershell
   git add README.md package.json src/monitoring src/interaction/interactionController.js src/main.js src/scene/labScene.js src/state/labState.js src/ui/canvasUi.js src/ui/vrPanel.js tests
   git commit -m "Integra el aula con monitoreo remoto"
   ```

4. Este checkout no tenía remoto configurado al preparar esta integración. Cuando decidas publicar, configura `origin` con el repositorio de aula existente `https://github.com/LlanderalArteaga/Interaccion_virtual.git` si sigue siendo el destino correcto y publica la rama: `git push -u origin practica-3-3`. No inicialices otro repositorio.
5. Abre un PR de `practica-3-3` hacia la rama configurada para GitHub Pages (`main`, si sigue configurada así), revisa y fusiona. Comprueba en **Settings → Pages** que use `/(root)`.
6. Abre la URL de Pages en Chrome y en Meta Quest Browser; comprueba que COMENZAR espere la respuesta 201, que el WSS del dashboard reciba el nuevo intento y que cada evento se registre una vez.
7. Verifica un error y una recuperación, una caída temporal de red con reintento del mismo UUID, cancelación por REINICIAR, finalización 20/20 y recuperación después de salir y reanudar VR. Marca como no probada cualquier interacción que no ejecutes en el visor.
