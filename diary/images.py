FRAME_MARKERS = {0xC0, 0xC1, 0xC2}


def is_jpeg(data, *, max_edge=2048, square=False):
    if not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
        return False

    position = 2
    frame = False
    # Check the JPEG headers before the scan, including dimensions.
    while position < len(data) - 4:
        if data[position] != 0xFF:
            return False
        while position < len(data) - 4 and data[position] == 0xFF:
            position += 1
        marker = data[position]
        length = int.from_bytes(data[position + 1:position + 3], 'big')
        end = position + 1 + length
        if length < 2 or end > len(data) - 2:
            return False
        if marker in FRAME_MARKERS:
            if frame or length < 11 or data[position + 3] != 8:
                return False
            height = int.from_bytes(data[position + 4:position + 6], 'big')
            width = int.from_bytes(data[position + 6:position + 8], 'big')
            channels = data[position + 8]
            if not (1 <= width <= max_edge and 1 <= height <= max_edge and channels in {1, 3}):
                return False
            if (square and width != height) or length != 8 + 3 * channels:
                return False
            frame = True
        elif marker == 0xDA:
            return frame and length >= 8 and end < len(data) - 2
        elif marker not in {0xC4, 0xDB, 0xDD, 0xFE} and not 0xE0 <= marker <= 0xEF:
            return False
        position = end
    return False
