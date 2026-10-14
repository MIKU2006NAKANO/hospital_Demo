from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


OUTPUT = r"C:\Users\MIKU\Desktop\hospital_Demo\Documentacion_HTTPS_Instalacion_Movil.docx"


def set_cell_shading(cell, fill):
    cell_properties = cell._tc.get_or_add_tcPr()
    shading = OxmlElement('w:shd')
    shading.set(qn('w:fill'), fill)
    cell_properties.append(shading)


def set_cell_border(cell, color='D9D9D9'):
    cell_properties = cell._tc.get_or_add_tcPr()
    borders = cell_properties.first_child_found_in('w:tcBorders')
    if borders is None:
        borders = OxmlElement('w:tcBorders')
        cell_properties.append(borders)
    for edge_name in ('top', 'left', 'bottom', 'right'):
        edge = borders.find(qn(f'w:{edge_name}'))
        if edge is None:
            edge = OxmlElement(f'w:{edge_name}')
            borders.append(edge)
        edge.set(qn('w:val'), 'single')
        edge.set(qn('w:sz'), '6')
        edge.set(qn('w:color'), color)


def set_cell_margins(cell, top=100, start=120, bottom=100, end=120):
    cell_properties = cell._tc.get_or_add_tcPr()
    margins = cell_properties.first_child_found_in('w:tcMar')
    if margins is None:
        margins = OxmlElement('w:tcMar')
        cell_properties.append(margins)
    for side, value in [('top', top), ('start', start), ('bottom', bottom), ('end', end)]:
        element = margins.find(qn(f'w:{side}'))
        if element is None:
            element = OxmlElement(f'w:{side}')
            margins.append(element)
        element.set(qn('w:w'), str(value))
        element.set(qn('w:type'), 'dxa')


def set_repeat_table_header(row):
    row_properties = row._tr.get_or_add_trPr()
    header = OxmlElement('w:tblHeader')
    header.set(qn('w:val'), 'true')
    row_properties.append(header)


def style_run(run, size=10.5, bold=False, color='000000', font='Arial'):
    run.font.name = font
    run._element.rPr.rFonts.set(qn('w:ascii'), font)
    run._element.rPr.rFonts.set(qn('w:hAnsi'), font)
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)


def add_body(doc, text, before=0, after=6):
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_before = Pt(before)
    paragraph.paragraph_format.space_after = Pt(after)
    paragraph.paragraph_format.line_spacing = 1.12
    style_run(paragraph.add_run(text))
    return paragraph


def add_bullet(doc, text):
    paragraph = doc.add_paragraph(style='List Bullet')
    paragraph.paragraph_format.space_after = Pt(3)
    paragraph.paragraph_format.line_spacing = 1.08
    style_run(paragraph.add_run(text))
    return paragraph


def add_heading(doc, text, level=1):
    paragraph = doc.add_paragraph(style=f'Heading {level}')
    paragraph.paragraph_format.space_before = Pt(11 if level == 1 else 8)
    paragraph.paragraph_format.space_after = Pt(4)
    run = paragraph.add_run(text)
    style_run(run, size=13 if level == 1 else 11.5, bold=True)
    return paragraph


def add_code_line(doc, text):
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.left_indent = Inches(0.22)
    paragraph.paragraph_format.space_after = Pt(2)
    style_run(paragraph.add_run(text), size=9.5, font='Consolas')
    return paragraph


def add_two_column_table(doc, rows):
    table = doc.add_table(rows=0, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    for index, (label, value) in enumerate(rows):
        cells = table.add_row().cells
        cells[0].width = Inches(1.65)
        cells[1].width = Inches(5.05)
        for cell in cells:
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            set_cell_border(cell)
            set_cell_margins(cell)
        if index % 2 == 1:
            set_cell_shading(cells[0], 'F3F7FA')
            set_cell_shading(cells[1], 'F3F7FA')
        style_run(cells[0].paragraphs[0].add_run(label), bold=True)
        style_run(cells[1].paragraphs[0].add_run(value))
    doc.add_paragraph().paragraph_format.space_after = Pt(1)
    return table


def add_requirements_table(doc):
    table = doc.add_table(rows=1, cols=3)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    widths = [Inches(1.8), Inches(3.05), Inches(1.85)]
    headers = ['Componente', 'Requisito', 'Responsable']
    for cell, width, text in zip(table.rows[0].cells, widths, headers):
        cell.width = width
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        set_cell_shading(cell, '163A5F')
        set_cell_border(cell, '163A5F')
        set_cell_margins(cell)
        style_run(cell.paragraphs[0].add_run(text), bold=True, color='FFFFFF')
        cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    set_repeat_table_header(table.rows[0])

    rows = [
        ('Nombre del sistema', 'Un nombre estable que funcione en la red del hospital, por ejemplo tickets.nombre-del-hospital. No se debe usar solo la direccion IP.', 'Red o DNS'),
        ('Certificado TLS', 'Certificado vigente para el nombre elegido, emitido por una autoridad publica o por la autoridad certificadora interna ya instalada en los telefonos.', 'Seguridad o infraestructura'),
        ('Servidor web', 'HTTPS por el puerto 443. Puede terminar TLS directamente en Node.js o en un proxy inverso como IIS, Nginx o Caddy.', 'Infraestructura'),
        ('Firewall', 'Permitir a los telefonos autorizados llegar al puerto 443. El puerto 3000 debe quedar solo para el servidor o la red interna que corresponda.', 'Red o seguridad'),
        ('Aplicacion', 'Configurar las rutas del certificado y reiniciar el servicio. La aplicacion ya incluye manifiesto y service worker para la instalacion movil.', 'Desarrollo o soporte')
    ]

    for index, row_data in enumerate(rows):
        cells = table.add_row().cells
        for cell, width, text in zip(cells, widths, row_data):
            cell.width = width
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            set_cell_border(cell)
            set_cell_margins(cell, top=120, bottom=120)
            if index % 2 == 1:
                set_cell_shading(cell, 'F5F8FB')
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.05
            style_run(paragraph.add_run(text), size=9.2, bold=(cell is cells[0]))
    doc.add_paragraph().paragraph_format.space_after = Pt(1)
    return table


def create_document():
    doc = Document()
    section = doc.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(0.72)
    section.bottom_margin = Inches(0.68)
    section.left_margin = Inches(0.72)
    section.right_margin = Inches(0.72)

    normal_style = doc.styles['Normal']
    normal_style.font.name = 'Arial'
    normal_style._element.rPr.rFonts.set(qn('w:ascii'), 'Arial')
    normal_style._element.rPr.rFonts.set(qn('w:hAnsi'), 'Arial')
    normal_style.font.size = Pt(10.5)

    title = doc.add_paragraph(style='Title')
    title.alignment = WD_ALIGN_PARAGRAPH.LEFT
    title.paragraph_format.space_after = Pt(4)
    title_run = title.add_run('Solicitud de Habilitación HTTPS para Instalación Móvil')
    style_run(title_run, size=20, bold=True)

    subtitle = doc.add_paragraph()
    subtitle.paragraph_format.space_after = Pt(13)
    style_run(subtitle.add_run('Sistema de Tickets del Hospital Regional de Cobán'), size=11, color='4B5563')

    add_two_column_table(doc, [
        ('Dirigido a', 'Departamento de Informática y Redes'),
        ('Fecha', '13 de octubre de 2026'),
        ('Solicitud', 'Habilitar acceso seguro para permitir la instalación directa del sistema en teléfonos Android'),
        ('Prioridad', 'Operativa y de seguridad')
    ])

    add_body(doc, 'Se solicita habilitar el acceso seguro HTTPS al Sistema de Tickets. Esta configuración permitirá que, al tocar el botón de instalación desde un teléfono Android, Chrome muestre su ventana nativa para instalar el sistema como acceso directo en la pantalla de inicio. Actualmente el sistema se consulta mediante una dirección HTTP con IP local, condición que Android no acepta para activar dicha instalación.')

    add_heading(doc, 'Situación actual')
    add_two_column_table(doc, [
        ('Dirección actual', 'http://192.168.0.107:3000'),
        ('Resultado en Android', 'Chrome permite abrir el sistema, pero no permite invocar el instalador desde el botón por tratarse de HTTP.'),
        ('Consecuencia', 'El usuario debe usar el menú del navegador de forma manual y no recibe la instalación directa solicitada.')
    ])

    add_heading(doc, 'Resultado solicitado')
    add_body(doc, 'Publicar el sistema mediante una dirección HTTPS confiable. Al abrir esa dirección en Android, el botón de instalación del sistema debe mostrar la interfaz nativa de Chrome y, tras la confirmación del usuario, crear el icono Hospital Cobán en la pantalla de inicio.')

    add_heading(doc, 'Requisitos técnicos')
    add_requirements_table(doc)

    add_heading(doc, 'Configuración requerida en el servidor')
    add_body(doc, 'La aplicación ya admite HTTPS. Si se termina TLS directamente en el servidor Node.js, el equipo técnico debe guardar el certificado y la clave privada fuera del repositorio y configurar las variables de entorno siguientes en el archivo utilizado para iniciar el backend:')
    add_code_line(doc, 'USE_HTTPS=true')
    add_code_line(doc, 'TLS_CERT_PATH=certs/nombre-del-host.cert.pem')
    add_code_line(doc, 'TLS_KEY_PATH=certs/nombre-del-host.key.pem')
    add_body(doc, 'Las rutas anteriores son ejemplos. Deben apuntar a los archivos entregados por la autoridad certificadora. La clave privada debe tener permisos de lectura solo para la cuenta que ejecuta el servicio y nunca debe enviarse por correo ni guardarse en el código fuente.', after=5)

    add_heading(doc, 'Alternativas de implementación')
    add_bullet(doc, 'Opción recomendada: un proxy inverso institucional con HTTPS en el puerto 443 y un certificado confiable. El proxy dirige las solicitudes al servicio interno del sistema.')
    add_bullet(doc, 'Opción directa: Node.js sirve HTTPS con el certificado y la clave privada configurados mediante las variables anteriores.')
    add_body(doc, 'Debe elegirse una sola opción. Los certificados autofirmados no son adecuados para este objetivo salvo que la autoridad certificadora interna esté instalada y sea confiable en todos los teléfonos institucionales.', after=5)

    add_heading(doc, 'Pruebas de aceptación')
    for text in [
        'El nombre HTTPS abre desde una computadora y desde un teléfono conectado a la red autorizada, sin advertencias de certificado.',
        'El navegador muestra el icono de conexión segura y el sistema carga correctamente después de iniciar sesión.',
        'Al tocar Crear acceso directo o Instalar aplicación, Chrome muestra su diálogo nativo de instalación, no un mensaje de instrucciones.',
        'Después de confirmar, aparece el icono Hospital Cobán en la pantalla de inicio y abre el sistema en modo independiente.',
        'Los registros creados desde computadora y teléfono continúan sincronizándose a través del servidor.'
    ]:
        add_bullet(doc, text)

    add_heading(doc, 'Información que debe entregar Informática')
    add_body(doc, 'Para finalizar la configuración se requiere el nombre HTTPS asignado al sistema, la ubicación segura del certificado y de la clave privada, y la confirmación de que el puerto 443 está disponible para los teléfonos autorizados. Con esos datos se configura el servicio y se realizan las pruebas de aceptación.')

    doc.save(OUTPUT)


if __name__ == '__main__':
    create_document()
