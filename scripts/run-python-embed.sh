#!/bin/bash
set -e

# Change to the directory of this script
cd "$(dirname "$0")"

if [ ! -d "venv" ]; then
    echo "Creating Python virtual environment..."
    python3 -m venv venv
fi

echo "Activating virtual environment..."
source venv/bin/activate

echo "Installing required packages..."
pip install --upgrade pip
pip install torch sentence-transformers psycopg2-binary numpy

echo "Running embedding script..."
python embed-leads.py
