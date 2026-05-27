# Animacion magnetica

Prototipo HTML/Canvas que usa `particulas.svg` como nube inicial y `FORMA2.svg` como figura magnetica.

Esta version optimizada distribuye las particulas dentro del relleno real de la palabra WBA, respetando huecos internos como los de la B y la A. Al activarse, usa mas densidad y contraste para que las letras se lean mejor.

Para probarlo desde esta carpeta:

```powershell
python -m http.server 4173
```

Luego abre:

```text
http://localhost:4173
```

El efecto tiene una ola sutil en reposo. Al pasar el mouse cerca de la figura, las particulas se acercan y rellenan la palabra magneticamente.

Tambien existe `index2.html`, una version controlada por scroll. En esa version el canvas queda fijo como fondo: inicia como un campo libre de particulas azules que usa mejor el ancho del viewport, el mouse levanta y desplaza suavemente las particulas, y el primer scroll va directo hacia WBA sin una instancia intermedia. La paleta de particulas queda limitada a azul y blanco.

`index3.html` es la base del siguiente nivel con las mismas instancias y tiempos de `index2.html`. Mantiene el campo inicial azul, la paleta azul/blanco, el mouse interactivo y las pausas de lectura por instancia.

En `index3.html` las particulas ya no son cuadrados: se dibujan como pequenas celulas/destellos organicos con contorno vivo.

La instancia "Onda Horizontal" de `index3.html` fue reformulada como ADN: ocupa la misma ranura del scroll, sin crear escenas intermedias, y usa solo dos hebras que fluyen lentamente.

La instancia de las dos columnas ahora funciona como dos columnas verticales de ancho parejo: una azul y una blanca, con particulas que giran y suben lentamente de forma continua.
