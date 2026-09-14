# Automatización Mensual (Día 5)

Para que el programa se inicie automáticamente todos los 5 de cada mes sin necesidad de apretar botones, podés usar el Programador de Tareas (Task Scheduler) de Windows.

Para eso, creamos un archivo `run_all.bat` que ejecuta todo el flujo de corrido (descarga primero, y cuando termina, envía los WhatsApps).

## Pasos para configurarlo en Windows:

1. Abrí el menú inicio de Windows, escribí **"Programador de tareas"** (o Task Scheduler) y abrilo.
2. En el panel de la derecha, hacé clic en **"Crear tarea básica..."**.
3. **Nombre:** Ponele algo como `Automatizacion VEPs Dia 5`. Dale a Siguiente.
4. **Desencadenador:** Seleccioná **Mensualmente** (Monthly).
5. En la configuración de meses, marcá **Todos los meses**. En días, marcá el **5**. Poné una hora en la que sepas que la compu va a estar prendida (ej. 10:00 AM).
6. **Acción:** Elegí **Iniciar un programa**.
7. En el cuadro de Programa/Script, hacé clic en Examinar y buscá el archivo `run_all.bat` que está en la carpeta de este proyecto (`proyecto_veps_js\run_all.bat`).
8. **MUY IMPORTANTE:** En la casilla que dice **"Iniciar en (opcional)"**, tenés que escribir la ruta completa de la carpeta donde está el proyecto (ejemplo: `C:\Users\TuUsuario\Desktop\proyecto_veps_js`).
9. Dale a Finalizar.

¡Listo! Todos los 5 de cada mes a la hora indicada, se va a abrir una ventana negra y el programa va a hacer su magia solo. Asegurate de tener el Excel de clientes cerrado y actualizado antes de ese día.
